// quicknote-sync-server: the sync server on its own.
//
//   quicknote-sync-server --data <dir> [--port 8787] [--bind 127.0.0.1]
//
// The access key comes from QUICKNOTE_SYNC_KEY, or from <dir>/access-key,
// which is created (and the key printed, once) on the first run.
use quicknote_sync::{key_path, load_or_create_key, Config, Server, StartError, DEFAULT_MAX_FILE_MB, DEFAULT_PORT, DEFAULT_RETENTION_DAYS, MIN_KEY_LENGTH};
use std::net::IpAddr;
use std::path::PathBuf;
use std::process::ExitCode;

const USAGE: &str = "Quicknote sync server

Usage: quicknote-sync-server --data <dir> [options]

Options:
  --data <dir>            Where vaults are kept (created if missing)
  --port <port>           Port to listen on (default 8787)
  --bind <address>        Address to listen on (default 127.0.0.1; 0.0.0.0 for every network)
  --max-file-mb <n>       Largest file synced, in MiB (default 100)
  --retention-days <n>    How long replaced versions are kept for merging (default 60)
  --trust-proxy           Take client addresses from X-Forwarded-For from any peer
  --web <dir>             Also serve the web app in <dir>, and agents at /mcp. The web app
                          asks for no key: only behind a login (see docs/umbrel.md)
  -h, --help              Show this help
  -V, --version           Show the version

The access key is read from QUICKNOTE_SYNC_KEY, or from <dir>/access-key
(generated on the first run). Expose the server to your other devices with
`tailscale funnel 8787` or another tunnel; see docs/sync.md.";

struct Args {
    data: PathBuf,
    port: u16,
    bind: IpAddr,
    max_file_mb: u64,
    retention_days: u64,
    trust_proxy: bool,
    web: Option<PathBuf>,
}

fn parse_args() -> Result<Option<Args>, String> {
    let mut data = None;
    let mut port = DEFAULT_PORT;
    let mut bind: IpAddr = "127.0.0.1".parse().unwrap();
    let mut max_file_mb = DEFAULT_MAX_FILE_MB;
    let mut retention_days = DEFAULT_RETENTION_DAYS;
    let mut trust_proxy = false;
    let mut web = None;
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        let mut value = |name: &str| args.next().ok_or_else(|| format!("{name} needs a value"));
        match arg.as_str() {
            "-h" | "--help" => {
                println!("{USAGE}");
                return Ok(None);
            }
            "-V" | "--version" => {
                println!("quicknote-sync-server {}", quicknote_sync::api::VERSION);
                return Ok(None);
            }
            "--data" => data = Some(PathBuf::from(value("--data")?)),
            "--port" => port = value("--port")?.parse().map_err(|_| "--port must be a number from 0 to 65535")?,
            "--bind" => bind = value("--bind")?.parse().map_err(|_| "--bind must be an IP address, like 127.0.0.1 or 0.0.0.0")?,
            "--max-file-mb" => max_file_mb = value("--max-file-mb")?.parse().ok().filter(|n| (1..=4096).contains(n)).ok_or("--max-file-mb must be from 1 to 4096")?,
            "--retention-days" => retention_days = value("--retention-days")?.parse().ok().filter(|n| (1..=3650).contains(n)).ok_or("--retention-days must be from 1 to 3650")?,
            "--trust-proxy" => trust_proxy = true,
            "--web" => web = Some(PathBuf::from(value("--web")?)),
            other => return Err(format!("Unknown option {other}")),
        }
    }
    let data = data.ok_or("--data <dir> is required")?;
    Ok(Some(Args { data, port, bind, max_file_mb, retention_days, trust_proxy, web }))
}

#[tokio::main]
async fn main() -> ExitCode {
    let args = match parse_args() {
        Ok(Some(args)) => args,
        Ok(None) => return ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("{message}\n\n{USAGE}");
            return ExitCode::from(2);
        }
    };
    if let Err(error) = std::fs::create_dir_all(&args.data) {
        eprintln!("Can't create {}: {error}", args.data.display());
        return ExitCode::FAILURE;
    }
    let (key, key_note) = match std::env::var("QUICKNOTE_SYNC_KEY") {
        Ok(key) if !key.trim().is_empty() => {
            let key = key.trim().to_string();
            if key.len() < MIN_KEY_LENGTH {
                eprintln!("QUICKNOTE_SYNC_KEY must be at least {MIN_KEY_LENGTH} characters");
                return ExitCode::from(2);
            }
            (key, "  Access key: from QUICKNOTE_SYNC_KEY".to_string())
        }
        _ => match load_or_create_key(&args.data) {
            Ok((key, true)) => {
                let note = format!(
                    "  New access key (saved in {}):\n\n      {key}\n\n  Enter it on each device in Quicknote: Settings → Sync.",
                    key_path(&args.data).display()
                );
                (key, note)
            }
            Ok((key, false)) => (key, format!("  Access key: in {}", key_path(&args.data).display())),
            Err(error) => {
                eprintln!("Can't read or create the access key: {error}");
                return ExitCode::FAILURE;
            }
        },
    };
    let mut config = Config::new(args.data.clone(), key);
    config.port = args.port;
    config.bind = args.bind;
    config.max_file_size = args.max_file_mb * 1024 * 1024;
    config.retention_days = args.retention_days;
    config.trust_proxy = args.trust_proxy;
    config.web = args.web.clone();
    let server = match Server::bind(config).await {
        Ok(server) => server,
        Err(StartError::Listen(error)) => {
            eprintln!("Can't listen on {}:{}: {error}", args.bind, args.port);
            return ExitCode::FAILURE;
        }
        Err(error) => {
            eprintln!("{error}");
            return ExitCode::FAILURE;
        }
    };
    let address = server.local_addr().map(|a| a.to_string()).unwrap_or_default();
    println!("Quicknote sync server {}", quicknote_sync::api::VERSION);
    println!("  Listening on http://{address}");
    println!("  Data: {}", args.data.display());
    println!("{key_note}");
    if args.web.is_some() {
        println!("  Web app: http://{address}/ (no key asked: keep it behind a login)");
        println!("  Agents: http://{address}/mcp");
    } else {
        println!("  Reach it from other devices with `tailscale funnel {}` (see docs/sync.md).", args.port);
    }
    server.run(shutdown_signal()).await;
    println!("Stopped.");
    ExitCode::SUCCESS
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let terminate = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut signal) => {
                signal.recv().await;
            }
            Err(_) => std::future::pending::<()>().await,
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();
    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
}
