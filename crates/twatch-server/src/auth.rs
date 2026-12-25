//! Local-first authentication and browser hardening.

use axum::extract::{Request, State};
use axum::http::{HeaderValue, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};

use crate::error::ApiError;
use crate::routes::paths;
use crate::state::{AppState, GuestGrant};

/// Extract a bearer token or the `twatch_token` cookie.
#[must_use]
pub fn token_from_headers(headers: &header::HeaderMap) -> Option<String> {
    if let Some(value) = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok())
        && let Some(token) = value.strip_prefix("Bearer ")
    {
        return Some(token.to_owned());
    }
    let cookies = headers.get(header::COOKIE).and_then(|v| v.to_str().ok())?;
    cookies.split(';').find_map(|cookie| {
        cookie.trim().strip_prefix("twatch_token=").map(std::string::ToString::to_string)
    })
}

#[must_use]
pub fn has_valid_token(headers: &header::HeaderMap, expected: &str) -> bool {
    if let Some(value) = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok())
        && let Some(token) = value.strip_prefix("Bearer ")
        && constant_time_eq(token.as_bytes(), expected.as_bytes())
    {
        return true;
    }
    if let Some(cookies) = headers.get(header::COOKIE).and_then(|v| v.to_str().ok()) {
        for cookie in cookies.split(';') {
            if let Some(token) = cookie.trim().strip_prefix("twatch_token=")
                && constant_time_eq(token.as_bytes(), expected.as_bytes())
            {
                return true;
            }
        }
    }
    false
}

fn cookie_value(headers: &header::HeaderMap, name: &str) -> Option<String> {
    let cookies = headers.get(header::COOKIE).and_then(|v| v.to_str().ok())?;
    let prefix = format!("{name}=");
    cookies.split(';').find_map(|cookie| cookie.trim().strip_prefix(&prefix).map(str::to_owned))
}

fn bearer_value(headers: &header::HeaderMap) -> Option<String> {
    let value = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok())?;
    value.strip_prefix("Bearer ").map(str::to_owned)
}

/// Extract a guest invite/session token from an Authorization bearer header
/// (native app clients) or the `twatch_guest` cookie.
#[must_use]
pub fn guest_token_from_headers(headers: &header::HeaderMap) -> Option<String> {
    bearer_value(headers)
        .filter(|token| !token.is_empty())
        .or_else(|| cookie_value(headers, "twatch_guest").filter(|token| !token.is_empty()))
}

#[must_use]
pub fn guest_grant(state: &AppState, headers: &header::HeaderMap) -> Option<GuestGrant> {
    let token = guest_token_from_headers(headers)?;
    state.guest_grant(&token)
}

/// Paths a room-scoped guest token may use, including over the public tunnel.
/// This is a metadata/sync-only surface: no media, library, downloads, config,
/// history, plugins, or admin routes are ever reachable.
fn guest_path_allowed(request: &Request) -> bool {
    matches!(
        (request.method().as_str(), request.uri().path()),
        ("POST", paths::PARTY_GUEST_JOIN)
            | ("POST", paths::PARTY_GUEST_LEAVE)
            | ("GET", paths::PARTY_GUEST_WS)
    )
}

#[must_use]
pub fn request_is_public_host(state: &AppState, headers: &header::HeaderMap) -> bool {
    let host = headers.get(header::HOST).and_then(|v| v.to_str().ok()).unwrap_or_default();
    state.public_origin().is_some_and(|(_, authority)| authority.eq_ignore_ascii_case(host))
}

#[must_use]
pub fn request_is_https(state: &AppState, headers: &header::HeaderMap) -> bool {
    if headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|proto| proto.eq_ignore_ascii_case("https"))
    {
        return true;
    }
    request_is_public_host(state, headers)
        && state.public_origin().is_some_and(|(scheme, _)| scheme == "https")
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (left, right) in a.iter().zip(b) {
        diff |= left ^ right;
    }
    diff == 0
}

fn hostname(host: &str) -> &str {
    if let Some(rest) = host.strip_prefix('[') {
        return rest.split(']').next().unwrap_or(rest);
    }
    host.split(':').next().unwrap_or(host)
}

fn is_loopback_host(host: &str) -> bool {
    matches!(hostname(host), "localhost" | "127.0.0.1" | "::1")
}

fn origin_hostname(origin: &str) -> Option<&str> {
    let authority = origin.strip_prefix("http://").or_else(|| origin.strip_prefix("https://"))?;
    Some(hostname(authority))
}

/// Reject DNS-rebinding hosts and cross-origin mutations.
fn check_host_and_origin(state: &AppState, request: &Request) -> Result<(), ApiError> {
    let host =
        request.headers().get(header::HOST).and_then(|v| v.to_str().ok()).unwrap_or("127.0.0.1");
    let public = state.public_origin();
    let matches_public_host =
        public.as_ref().is_some_and(|(_, authority)| authority.eq_ignore_ascii_case(host));

    if !state.allow_remote && !is_loopback_host(host) && !matches_public_host {
        return Err(ApiError::forbidden("Refusing an unknown Host header"));
    }

    if let Some(origin) = request.headers().get(header::ORIGIN).and_then(|v| v.to_str().ok()) {
        let Some(origin_host) = origin_hostname(origin) else {
            return Err(ApiError::forbidden("Invalid Origin header"));
        };
        let matches_public_origin = public.as_ref().is_some_and(|(scheme, authority)| {
            origin.eq_ignore_ascii_case(&format!("{scheme}://{authority}"))
        });
        if matches_public_origin {
            return Ok(());
        }
        if !state.allow_remote {
            if !is_loopback_host(origin_host) {
                return Err(ApiError::forbidden("Cross-origin requests are not allowed"));
            }
        } else if origin_host != hostname(host) {
            return Err(ApiError::forbidden("Origin does not match Host"));
        }
    }

    Ok(())
}

/// Middleware for every `/api` route except the health probe.
pub async fn require_token(
    State(state): State<AppState>,
    request: Request,
    next: Next,
) -> Result<Response, ApiError> {
    check_host_and_origin(&state, &request)?;
    if request_is_public_host(&state, request.headers()) {
        let Some(_grant) = guest_grant(&state, request.headers()) else {
            return Err(ApiError::unauthorized());
        };
        if !guest_path_allowed(&request) {
            return Err(ApiError::forbidden(
                "This route is not available on the public party host",
            ));
        }
        return Ok(next.run(request).await);
    }
    if has_valid_token(request.headers(), &state.token) {
        return Ok(next.run(request).await);
    }
    if guest_grant(&state, request.headers()).is_some() && guest_path_allowed(&request) {
        return Ok(next.run(request).await);
    }
    Err(ApiError::unauthorized())
}

/// Add a long-lived HttpOnly cookie to the SPA entry response.
#[must_use]
pub fn token_cookie(token: &str) -> HeaderValue {
    HeaderValue::from_str(&format!(
        "twatch_token={token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000"
    ))
    .unwrap_or_else(|_| HeaderValue::from_static("twatch_token=invalid; Path=/"))
}

/// Standard browser hardening headers.
pub async fn security_headers(request: Request, next: Next) -> Response {
    let mut response = next.run(request).await;
    let headers = response.headers_mut();
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    headers.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    headers.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static(
            // JASSUB's Emscripten worker generates JS invokers with Function().
            // All script sources are served by this local daemon; subtitle files
            // are parsed, never evaluated as JavaScript.
            "default-src 'self'; img-src 'self' data: blob: https:; media-src 'self' blob: data:; \
             style-src 'self' 'unsafe-inline' blob:; script-src 'self' 'wasm-unsafe-eval' 'unsafe-eval'; \
             worker-src 'self'; connect-src 'self' ws: wss: https://api.github.com; \
             font-src 'self' data:; frame-src 'self' blob:; \
             object-src 'none'; base-uri 'self'; frame-ancestors 'self'",
        ),
    );
    response
}

/// Helper for handlers that need the cookie after an index response.
pub fn with_cookie(mut response: Response, token: &str) -> Response {
    response.headers_mut().append(header::SET_COOKIE, token_cookie(token));
    response
}

/// Used by tests and the SPA bootstrap to tell whether a request is authenticated.
#[must_use]
pub fn is_authenticated(state: &AppState, headers: &header::HeaderMap) -> bool {
    has_valid_token(headers, &state.token)
}

/// Convert `ApiError` into a response without losing the `IntoResponse` import
/// in callers that only need a type.
pub fn error_response(error: ApiError) -> Response {
    error.into_response()
}
