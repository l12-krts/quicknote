// Who gets in: the access key (compared in constant time), the Origin check
// (DNS-rebinding protection: browsers always send one, agents don't), and
// rate limits — a cap on all requests and a growing lockout for a client that
// keeps sending wrong keys.
use axum::http::{header, HeaderMap};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::Mutex;
use std::time::{Duration, Instant};

// Equal keys, in time that doesn't depend on where they differ (or on their
// lengths: both are hashed to 32 bytes first).
pub fn keys_match(given: &[u8], expected: &str) -> bool {
    if expected.is_empty() {
        return false;
    }
    let a = Sha256::digest(given);
    let b = Sha256::digest(expected.as_bytes());
    let diff = a.iter().zip(b.iter()).fold(0u8, |acc, (x, y)| acc | (x ^ y));
    std::hint::black_box(diff) == 0
}

pub enum Bearer<'a> {
    Missing,
    Malformed,
    Token(&'a [u8]),
}

// `Authorization: Bearer <key>` (exactly one such header).
pub fn bearer(headers: &HeaderMap) -> Bearer<'_> {
    let mut values = headers.get_all(header::AUTHORIZATION).iter();
    let Some(value) = values.next() else { return Bearer::Missing };
    if values.next().is_some() {
        return Bearer::Malformed;
    }
    let bytes = value.as_bytes();
    match bytes.iter().position(|b| *b == b' ') {
        Some(space) if bytes[..space].eq_ignore_ascii_case(b"bearer") => {
            let token = bytes[space..].trim_ascii();
            if token.is_empty() { Bearer::Malformed } else { Bearer::Token(token) }
        }
        _ => Bearer::Malformed,
    }
}

// Requests from web pages carry an Origin; agents and tunnels don't add one.
// Any Origin is refused, so a page can't reach the server through a
// rebinding DNS name (and there are no CORS headers for it to read anyway).
pub fn origin_allowed(headers: &HeaderMap) -> bool {
    !headers.contains_key(header::ORIGIN)
}

// Who's asking, for the lockout: the address a tunnel on this machine says it
// forwards for (its own, rightmost X-Forwarded-For entry, or Cloudflare's
// header), otherwise the connection's address.
pub fn client_id(peer: IpAddr, headers: &HeaderMap) -> String {
    if peer.is_loopback() {
        let named = headers
            .get("cf-connecting-ip")
            .and_then(|v| v.to_str().ok())
            .map(str::trim)
            .or_else(|| {
                headers
                    .get_all("x-forwarded-for")
                    .iter()
                    .next_back()
                    .and_then(|v| v.to_str().ok())
                    .and_then(|v| v.rsplit(',').next())
                    .map(str::trim)
            })
            .and_then(|text| text.parse::<IpAddr>().ok());
        if let Some(ip) = named {
            return ip.to_string();
        }
    }
    peer.to_string()
}

const RATE_PER_SECOND: f64 = 20.0;
const BURST: f64 = 60.0;
const FAILURES_ALLOWED: u32 = 10;
const FAILURE_WINDOW: Duration = Duration::from_secs(10 * 60);
const FIRST_LOCKOUT: Duration = Duration::from_secs(60);
const MAX_LOCKOUT: Duration = Duration::from_secs(60 * 60);
const MAX_CLIENTS: usize = 4096;

struct Strikes {
    failures: u32,
    since: Instant,
    lockouts: u32,
    blocked_until: Option<Instant>,
}

struct LimiterState {
    tokens: f64,
    refilled: Instant,
    clients: HashMap<String, Strikes>,
}

pub struct Limiter {
    state: Mutex<LimiterState>,
}

impl Default for Limiter {
    fn default() -> Self {
        Limiter {
            state: Mutex::new(LimiterState { tokens: BURST, refilled: Instant::now(), clients: HashMap::new() }),
        }
    }
}

impl Limiter {
    // Ok, or how long to wait: the client is locked out, or everyone is
    // sending too much.
    pub fn admit(&self, client: &str) -> Result<(), Duration> {
        let now = Instant::now();
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(until) = state.clients.get(client).and_then(|s| s.blocked_until) {
            if until > now {
                return Err(until - now);
            }
        }
        let elapsed = now.duration_since(state.refilled).as_secs_f64();
        state.tokens = (state.tokens + elapsed * RATE_PER_SECOND).min(BURST);
        state.refilled = now;
        if state.tokens < 1.0 {
            return Err(Duration::from_secs(1));
        }
        state.tokens -= 1.0;
        Ok(())
    }

    // A wrong or missing key. The tenth in ten minutes locks the client out
    // for a minute, the next time for two, and so on up to an hour.
    pub fn failed(&self, client: &str) {
        let now = Instant::now();
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if state.clients.len() >= MAX_CLIENTS && !state.clients.contains_key(client) {
            state.clients.retain(|_, s| s.blocked_until.is_some_and(|until| until > now) || now.duration_since(s.since) < FAILURE_WINDOW);
            if state.clients.len() >= MAX_CLIENTS {
                // Flooded with made-up addresses: they share one record.
                return self.strike(&mut state, "*", now);
            }
        }
        self.strike(&mut state, client, now);
    }

    fn strike(&self, state: &mut LimiterState, client: &str, now: Instant) {
        let strikes = state
            .clients
            .entry(client.to_string())
            .or_insert(Strikes { failures: 0, since: now, lockouts: 0, blocked_until: None });
        if now.duration_since(strikes.since) > FAILURE_WINDOW {
            strikes.failures = 0;
            strikes.since = now;
        }
        strikes.failures += 1;
        if strikes.failures >= FAILURES_ALLOWED {
            let lockout = FIRST_LOCKOUT.saturating_mul(1 << strikes.lockouts.min(6)).min(MAX_LOCKOUT);
            strikes.lockouts += 1;
            strikes.failures = 0;
            strikes.since = now;
            strikes.blocked_until = Some(now + lockout);
        }
    }

    pub fn succeeded(&self, client: &str) {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        state.clients.remove(client);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    #[test]
    fn keys_compare_whole() {
        assert!(keys_match(b"qnk_abc", "qnk_abc"));
        assert!(!keys_match(b"qnk_abd", "qnk_abc"));
        assert!(!keys_match(b"qnk_ab", "qnk_abc"));
        assert!(!keys_match(b"", ""));
        assert!(!keys_match(b"anything", ""));
    }

    #[test]
    fn bearer_parsing() {
        let mut headers = HeaderMap::new();
        assert!(matches!(bearer(&headers), Bearer::Missing));
        headers.insert(header::AUTHORIZATION, HeaderValue::from_static("Bearer  qnk_x "));
        assert!(matches!(bearer(&headers), Bearer::Token(b"qnk_x")));
        headers.insert(header::AUTHORIZATION, HeaderValue::from_static("bearer qnk_x"));
        assert!(matches!(bearer(&headers), Bearer::Token(b"qnk_x")));
        headers.insert(header::AUTHORIZATION, HeaderValue::from_static("Basic qnk_x"));
        assert!(matches!(bearer(&headers), Bearer::Malformed));
        headers.insert(header::AUTHORIZATION, HeaderValue::from_static("Bearer "));
        assert!(matches!(bearer(&headers), Bearer::Malformed));
        headers.insert(header::AUTHORIZATION, HeaderValue::from_static("Bearer a"));
        headers.append(header::AUTHORIZATION, HeaderValue::from_static("Bearer b"));
        assert!(matches!(bearer(&headers), Bearer::Malformed));
    }

    #[test]
    fn origins_are_refused() {
        let mut headers = HeaderMap::new();
        assert!(origin_allowed(&headers));
        headers.insert(header::ORIGIN, HeaderValue::from_static("http://evil.example"));
        assert!(!origin_allowed(&headers));
        headers.insert(header::ORIGIN, HeaderValue::from_static("null"));
        assert!(!origin_allowed(&headers));
    }

    #[test]
    fn client_identity() {
        let local: IpAddr = "127.0.0.1".parse().unwrap();
        let remote: IpAddr = "10.0.0.5".parse().unwrap();
        let mut headers = HeaderMap::new();
        assert_eq!(client_id(local, &headers), "127.0.0.1");
        headers.insert("x-forwarded-for", HeaderValue::from_static("1.1.1.1, 203.0.113.9"));
        assert_eq!(client_id(local, &headers), "203.0.113.9");
        assert_eq!(client_id(remote, &headers), "10.0.0.5");
        headers.insert("x-forwarded-for", HeaderValue::from_static("not an ip"));
        assert_eq!(client_id(local, &headers), "127.0.0.1");
        headers.insert("cf-connecting-ip", HeaderValue::from_static("2001:db8::1"));
        assert_eq!(client_id(local, &headers), "2001:db8::1");
    }

    #[test]
    fn wrong_keys_lock_a_client_out() {
        let limiter = Limiter::default();
        for _ in 0..FAILURES_ALLOWED - 1 {
            limiter.failed("a");
        }
        assert!(limiter.admit("a").is_ok());
        limiter.failed("a");
        let wait = limiter.admit("a").unwrap_err();
        assert!(wait > Duration::from_secs(55) && wait <= FIRST_LOCKOUT);
        assert!(limiter.admit("b").is_ok());
        // A success clears the record.
        limiter.failed("b");
        limiter.succeeded("b");
        assert!(!limiter.state.lock().unwrap().clients.contains_key("b"));
    }

    #[test]
    fn floods_are_capped() {
        let limiter = Limiter::default();
        let admitted = (0..200).filter(|_| limiter.admit("c").is_ok()).count();
        assert!((BURST as usize..BURST as usize + 5).contains(&admitted));
    }
}
