// Who gets in: the access key (compared in constant time), the Origin check
// (DNS-rebinding protection: browsers always send one, agents don't), and
// rate limits — a cap on requests with the key, another on requests without
// it, and a growing lockout for a client that keeps sending wrong keys.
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

// A token bucket: RATE_PER_SECOND, up to BURST at once.
struct Bucket {
    tokens: f64,
    refilled: Instant,
}

impl Bucket {
    fn full() -> Bucket {
        Bucket { tokens: BURST, refilled: Instant::now() }
    }

    fn take(&mut self, now: Instant) -> bool {
        let elapsed = now.duration_since(self.refilled).as_secs_f64();
        self.tokens = (self.tokens + elapsed * RATE_PER_SECOND).min(BURST);
        self.refilled = now;
        if self.tokens < 1.0 {
            return false;
        }
        self.tokens -= 1.0;
        true
    }
}

// Requests with the key and requests without it are counted apart, and only
// those without it are ever locked out: who sent a request is only what the
// tunnel (or the request itself) says, so otherwise a stranger could flood
// the server or send wrong keys in the user's name and lock their agents out.
struct LimiterState {
    admitted: Bucket,
    refused: Bucket,
    clients: HashMap<String, Strikes>,
}

pub struct Limiter {
    state: Mutex<LimiterState>,
}

impl Default for Limiter {
    fn default() -> Self {
        Limiter {
            state: Mutex::new(LimiterState { admitted: Bucket::full(), refused: Bucket::full(), clients: HashMap::new() }),
        }
    }
}

impl Limiter {
    // A request with the right key: Ok, or how long to wait when the agents
    // send too much.
    pub fn admit(&self) -> Result<(), Duration> {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if state.admitted.take(Instant::now()) { Ok(()) } else { Err(Duration::from_secs(1)) }
    }

    // A wrong or missing key: Ok (counted), or how long to wait when the
    // client is locked out or strangers send too much. The tenth in ten
    // minutes locks the client out for a minute, the next time for two, and
    // so on up to an hour.
    pub fn refuse(&self, client: &str) -> Result<(), Duration> {
        let now = Instant::now();
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let mut record = client;
        if state.clients.len() >= MAX_CLIENTS && !state.clients.contains_key(client) {
            state.clients.retain(|_, s| s.blocked_until.is_some_and(|until| until > now) || now.duration_since(s.since) < FAILURE_WINDOW);
            if state.clients.len() >= MAX_CLIENTS {
                // Flooded with made-up addresses: they share one record.
                record = "*";
            }
        }
        if let Some(until) = state.clients.get(record).and_then(|s| s.blocked_until) {
            if until > now {
                return Err(until - now);
            }
        }
        if !state.refused.take(now) {
            return Err(Duration::from_secs(1));
        }
        Self::strike(&mut state, record, now);
        Ok(())
    }

    fn strike(state: &mut LimiterState, client: &str, now: Instant) {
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
        for _ in 0..FAILURES_ALLOWED {
            assert!(limiter.refuse("a").is_ok());
        }
        let wait = limiter.refuse("a").unwrap_err();
        assert!(wait > Duration::from_secs(55) && wait <= FIRST_LOCKOUT);
        assert!(limiter.refuse("b").is_ok());
        // Requests with the key are never locked out.
        assert!(limiter.admit().is_ok());
    }

    #[test]
    fn floods_are_capped_apart() {
        let limiter = Limiter::default();
        let admitted = (0..200).filter(|_| limiter.admit().is_ok()).count();
        assert!((BURST as usize..BURST as usize + 5).contains(&admitted));
        // Strangers flooding, each from a new address, don't use up the agents' share.
        let limiter = Limiter::default();
        let refused = (0..200).filter(|n| limiter.refuse(&format!("10.0.0.{n}")).is_ok()).count();
        assert!((BURST as usize..BURST as usize + 5).contains(&refused));
        assert!(limiter.admit().is_ok());
    }

    #[test]
    fn made_up_addresses_share_a_record() {
        let limiter = Limiter::default();
        {
            let mut state = limiter.state.lock().unwrap();
            let now = Instant::now();
            for n in 0..MAX_CLIENTS {
                Limiter::strike(&mut state, &format!("c{n}"), now);
            }
        }
        for n in 0..FAILURES_ALLOWED {
            assert!(limiter.refuse(&format!("new{n}")).is_ok());
        }
        // Locked out together.
        assert!(limiter.refuse("newest").is_err());
        let state = limiter.state.lock().unwrap();
        assert_eq!(state.clients.len(), MAX_CLIENTS + 1);
    }
}
