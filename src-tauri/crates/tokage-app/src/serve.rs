//! HTTP shell around [`crate::invoke`]. The desktop process binds loopback for its own
//! window; `tokage serve` can also publish the built UI.

use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{DefaultBodyLimit, State};
use axum::http::{header, HeaderValue, Method, Request, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::host::{self, Host};

const BOOT_JS: &str = r#"window.__TOKAGE_SERVER__=true;
try {
  var url = new URL(location.href);
  var token = url.searchParams.get("token");
  if (token) {
    sessionStorage.setItem("tokage.token", token);
    url.searchParams.delete("token");
    history.replaceState(null, "", url.pathname + url.search + url.hash);
  }
} catch (e) {}
"#;

pub const SERVE_HELP: &str = "\
tokage serve [--bind ADDR] [--token SECRET] [--web DIR] [--root DIR]

  --bind ADDR   Listen address (default 127.0.0.1:8787). A host without a port uses 8787.
  --token TEXT  Required when --bind is not a loopback address. Sent as
                Authorization: Bearer, or once as ?token= on the page URL.
  --web DIR     Built UI directory. Defaults to ./dist when that directory exists.
  --root DIR    Repeatable. When set, cwd/path arguments must stay inside these directories.
                A loopback bind without --token trusts the local user, same as the desktop app.
";

#[derive(Clone)]
struct Api {
    host: Arc<Host>,
    token: Option<String>,
    web: Option<PathBuf>,
}

/// Desktop loopback API. The window keeps its own assets; this only carries commands and events.
pub fn serve_local(host: Arc<Host>) -> Result<(), String> {
    let _runtime = host::enter_runtime();
    let listener = listen(SocketAddr::from(([127, 0, 0, 1], 8787)))?;
    let api = Api {
        host,
        token: None,
        web: None,
    };
    tokio::spawn(async move {
        if let Err(error) = axum::serve(listener, router(api)).await {
            tracing::error!("Tokage API stopped: {error}");
        }
    });
    Ok(())
}

pub async fn serve_cli(command: &[String], data_dir: Option<PathBuf>) -> Result<(), String> {
    let _ = tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .try_init();
    let mut bind = "127.0.0.1:8787".to_string();
    let mut token = None;
    let mut web = None;
    let mut roots = Vec::new();
    let mut args = command.iter().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--bind" => bind = required(&mut args, "--bind")?,
            "--token" => token = Some(required(&mut args, "--token")?),
            "--web" => web = Some(PathBuf::from(required(&mut args, "--web")?)),
            "--root" => roots.push(PathBuf::from(required(&mut args, "--root")?)),
            "--help" | "-h" => {
                println!("{SERVE_HELP}");
                return Ok(());
            }
            other => return Err(format!("Unknown argument: {other}")),
        }
    }
    let addr = parse_bind(&bind)?;
    require_token(addr, token.as_deref())?;
    if let Some(dir) = &web {
        if !dir.is_dir() {
            return Err(format!("Web directory not found: {}", dir.display()));
        }
    } else if Path::new("dist").is_dir() {
        web = Some(PathBuf::from("dist"));
    }
    let (data, config) = match data_dir {
        Some(dir) => (dir.clone(), dir),
        None => host::default_dirs()?,
    };
    let host = Host::open(data, config, roots)?;
    host::start(host.clone());
    let listener = listen(addr)?;
    let ui = web
        .as_ref()
        .map(|dir| dir.display().to_string())
        .unwrap_or_else(|| "API only".into());
    eprintln!("Tokage listening on http://{addr} ({ui})");
    let api = Api { host: host.clone(), token, web };
    axum::serve(listener, router(api))
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await
        .map_err(|e| e.to_string())?;
    host.shutdown();
    Ok(())
}

pub fn parse_bind(raw: &str) -> Result<SocketAddr, String> {
    if let Ok(addr) = raw.parse::<SocketAddr>() {
        return Ok(addr);
    }
    if let Ok(ip) = raw.parse::<std::net::IpAddr>() {
        return Ok(SocketAddr::new(ip, 8787));
    }
    Err(format!("Invalid --bind address: {raw}"))
}

pub fn require_token(addr: SocketAddr, token: Option<&str>) -> Result<(), String> {
    if token.is_some_and(|value| value.is_empty()) {
        return Err("--token cannot be empty".into());
    }
    if !addr.ip().is_loopback() && token.is_none() {
        return Err("A non-loopback bind requires --token. Refusing to start.".into());
    }
    Ok(())
}

fn required<'a>(args: &mut impl Iterator<Item = &'a String>, name: &str) -> Result<String, String> {
    args.next()
        .filter(|value| !value.is_empty() && !value.starts_with("--"))
        .cloned()
        .ok_or_else(|| format!("Missing value for {name}"))
}

fn listen(addr: SocketAddr) -> Result<tokio::net::TcpListener, String> {
    let listener = std::net::TcpListener::bind(addr).map_err(|e| format!("Tokage API {addr} is unavailable ({e})"))?;
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    tokio::net::TcpListener::from_std(listener).map_err(|e| e.to_string())
}

fn router(api: Api) -> Router {
    let mut routes = Router::new()
        .route("/api/health", get(health))
        .route("/api/invoke", post(invoke_cmd))
        .route("/events", get(events));
    if api.web.is_some() {
        routes = routes.route("/__tokage_server.js", get(boot_script)).fallback(static_or_index);
    }
    routes
        .layer(DefaultBodyLimit::max(32 * 1024 * 1024))
        .layer(middleware::from_fn_with_state(api.clone(), authorize))
        .layer(cors_layer())
        .layer(middleware::from_fn(private_network))
        .with_state(api)
}

fn cors_layer() -> tower_http::cors::CorsLayer {
    tower_http::cors::CorsLayer::new()
        .allow_origin([
            "http://localhost:1420".parse().unwrap(),
            "http://127.0.0.1:1420".parse().unwrap(),
            "http://tauri.localhost".parse().unwrap(),
            "https://tauri.localhost".parse().unwrap(),
            "tauri://localhost".parse().unwrap(),
        ])
        .allow_methods([Method::GET, Method::POST, Method::OPTIONS])
        .allow_headers([header::AUTHORIZATION, header::CONTENT_TYPE, header::ACCEPT])
}

async fn private_network(request: Request<axum::body::Body>, next: Next) -> Response {
    let mut response = next.run(request).await;
    response.headers_mut().insert(
        header::HeaderName::from_static("access-control-allow-private-network"),
        HeaderValue::from_static("true"),
    );
    response
}

async fn authorize(State(api): State<Api>, request: Request<axum::body::Body>, next: Next) -> Response {
    if request.method() == Method::OPTIONS || !protected(request.uri().path()) {
        return next.run(request).await;
    }
    if let Some(expected) = api.token.as_deref() {
        match presented_token(&request) {
            Some(presented) if tokens_match(&presented, expected) => next.run(request).await,
            _ => unauthorized(),
        }
    } else if let Some(origin) = request.headers().get(header::ORIGIN).and_then(|v| v.to_str().ok()) {
        let host = request.headers().get(header::HOST).and_then(|v| v.to_str().ok());
        if origin_ok(origin, host) {
            next.run(request).await
        } else {
            (StatusCode::FORBIDDEN, Json(json!({"ok": false, "error": "Origin is not allowed"}))).into_response()
        }
    } else {
        next.run(request).await
    }
}

fn protected(path: &str) -> bool {
    path == "/api/invoke" || path == "/events"
}

fn presented_token(request: &Request<axum::body::Body>) -> Option<String> {
    if let Some(header) = request.headers().get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()) {
        if let Some(token) = header.strip_prefix("Bearer ") {
            if !token.is_empty() {
                return Some(token.to_string());
            }
        }
    }
    request.uri().query().and_then(query_token)
}

fn query_token(query: &str) -> Option<String> {
    for pair in query.split('&') {
        let mut parts = pair.splitn(2, '=');
        if parts.next() == Some("token") {
            let value = parts.next().unwrap_or("");
            let decoded = urlencoding_decode(value);
            if !decoded.is_empty() {
                return Some(decoded);
            }
        }
    }
    None
}

fn urlencoding_decode(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => out.push(b' '),
            b'%' if i + 2 < bytes.len() => {
                let hex = &value[i + 1..i + 3];
                if let Ok(byte) = u8::from_str_radix(hex, 16) {
                    out.push(byte);
                    i += 3;
                    continue;
                }
                out.push(bytes[i]);
            }
            byte => out.push(byte),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn tokens_match(presented: &str, expected: &str) -> bool {
    if presented.len() != expected.len() {
        return false;
    }
    let mut diff = 0u8;
    for (left, right) in presented.bytes().zip(expected.bytes()) {
        diff |= left ^ right;
    }
    diff == 0
}

fn origin_ok(origin: &str, host: Option<&str>) -> bool {
    if matches!(
        origin,
        "tauri://localhost" | "http://tauri.localhost" | "https://tauri.localhost" | "http://localhost" | "http://127.0.0.1"
    ) || origin.starts_with("http://localhost:")
        || origin.starts_with("http://127.0.0.1:")
        || origin.starts_with("http://tauri.localhost")
        || origin.starts_with("https://tauri.localhost")
    {
        return true;
    }
    host.is_some_and(|host| origin == format!("http://{host}") || origin == format!("https://{host}"))
}

fn unauthorized() -> Response {
    (StatusCode::UNAUTHORIZED, Json(json!({"ok": false, "error": "Unauthorized"}))).into_response()
}

async fn health() -> Json<Value> {
    Json(json!({"ok": true}))
}

#[derive(Deserialize)]
struct InvokeBody {
    command: String,
    #[serde(default)]
    args: Value,
}

async fn invoke_cmd(State(api): State<Api>, Json(body): Json<InvokeBody>) -> Response {
    let args = if body.args.is_null() {
        Value::Object(Default::default())
    } else {
        body.args
    };
    match crate::invoke(api.host, &body.command, args).await {
        Ok(value) => (StatusCode::OK, Json(json!({"ok": true, "value": value}))).into_response(),
        Err(error) => (StatusCode::BAD_REQUEST, Json(json!({"ok": false, "error": error}))).into_response(),
    }
}

async fn events(State(api): State<Api>, upgrade: WebSocketUpgrade) -> impl IntoResponse {
    let host = api.host.clone();
    upgrade.on_upgrade(move |socket| push_events(host, socket))
}

async fn push_events(host: Arc<Host>, mut socket: WebSocket) {
    let mut events = host.subscribe();
    loop {
        match events.recv().await {
            Ok(event) => {
                let text = json!({"event": event.name, "payload": event.payload}).to_string();
                if socket.send(Message::Text(text.into())).await.is_err() {
                    break;
                }
            }
            Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
            Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
        }
    }
}

async fn boot_script() -> Response {
    (
        [
            (header::CONTENT_TYPE, "text/javascript; charset=utf-8"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        BOOT_JS,
    )
        .into_response()
}

async fn static_or_index(State(api): State<Api>, request: Request<axum::body::Body>) -> Response {
    let Some(web) = api.web.as_deref() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let path = request.uri().path();
    if let Some(file) = safe_file(web, path) {
        return file_response(&file, false);
    }
    let missing_asset = Path::new(path.trim_start_matches('/')).extension().is_some();
    if missing_asset {
        return StatusCode::NOT_FOUND.into_response();
    }
    let index = web.join("index.html");
    if index.is_file() {
        file_response(&index, true)
    } else {
        StatusCode::NOT_FOUND.into_response()
    }
}

fn safe_file(web: &Path, uri_path: &str) -> Option<PathBuf> {
    let rel = uri_path.trim_start_matches('/');
    if rel.is_empty() || rel.contains('\0') {
        return None;
    }
    let web_root = web.canonicalize().ok()?;
    let candidate = web_root.join(rel);
    if !candidate.is_file() {
        return None;
    }
    let file = candidate.canonicalize().ok()?;
    file.starts_with(&web_root).then_some(file)
}

fn file_response(path: &Path, index: bool) -> Response {
    let Ok(bytes) = std::fs::read(path) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let body = if index {
        inject_boot(&String::from_utf8_lossy(&bytes)).into_bytes()
    } else {
        bytes
    };
    let kind = content_type(path);
    let mut response = ([(header::CONTENT_TYPE, kind)], body).into_response();
    if index {
        response.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    }
    response
}

fn inject_boot(html: &str) -> String {
    const TAG: &str = "<script src=\"/__tokage_server.js\"></script>";
    if let Some(at) = html.find("<head>") {
        let mut out = String::with_capacity(html.len() + TAG.len());
        out.push_str(&html[..at + "<head>".len()]);
        out.push_str(TAG);
        out.push_str(&html[at + "<head>".len()..]);
        out
    } else {
        format!("{TAG}{html}")
    }
}

fn content_type(path: &Path) -> &'static str {
    match path.extension().and_then(|ext| ext.to_str()) {
        Some("html") => "text/html; charset=utf-8",
        Some("js") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("json") => "application/json",
        Some("png") => "image/png",
        Some("webp") => "image/webp",
        Some("woff2") => "font/woff2",
        Some("ico") => "image/x-icon",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn public_bind_without_a_token_is_refused() {
        let public = "0.0.0.0:8787".parse().unwrap();
        assert!(require_token(public, None).is_err());
        assert!(require_token(public, Some("secret")).is_ok());
        let local = "127.0.0.1:8787".parse().unwrap();
        assert!(require_token(local, None).is_ok());
        assert!(require_token(local, Some("")).is_err());
    }

    #[test]
    fn bind_defaults_a_bare_address_to_8787() {
        assert_eq!(parse_bind("127.0.0.1").unwrap(), "127.0.0.1:8787".parse().unwrap());
        assert_eq!(parse_bind("0.0.0.0:9000").unwrap().port(), 9000);
    }

    #[test]
    fn same_host_pages_are_allowed_and_other_sites_are_not() {
        assert!(origin_ok("http://tauri.localhost", None));
        assert!(origin_ok("http://192.168.1.9:8787", Some("192.168.1.9:8787")));
        assert!(!origin_ok("https://evil.example", Some("127.0.0.1:8787")));
    }
}
