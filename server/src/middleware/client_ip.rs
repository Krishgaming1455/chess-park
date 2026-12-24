use crate::config::TrustedProxyHeader;
use crate::AppState;
use axum::{
    async_trait,
    extract::{ConnectInfo, FromRequestParts},
    http::request::Parts,
};
use std::convert::Infallible;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ClientIp(pub IpAddr);

#[async_trait]
impl FromRequestParts<AppState> for ClientIp {
    type Rejection = Infallible;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let peer_ip = parts
            .extensions
            .get::<ConnectInfo<SocketAddr>>()
            .map(|ci| ci.0.ip());

        let resolved = match peer_ip {
            Some(ip) if ip.is_loopback() && state.config.trust_proxy_loopback => {
                extract_trusted_header(parts, state.config.trusted_proxy_header).unwrap_or(ip)
            }
            Some(ip) => ip,
            None => IpAddr::V4(Ipv4Addr::LOCALHOST),
        };

        Ok(ClientIp(resolved))
    }
}

fn extract_trusted_header(parts: &Parts, header: TrustedProxyHeader) -> Option<IpAddr> {
    match header {
        TrustedProxyHeader::None => None,
        TrustedProxyHeader::CfConnectingIp => {
            let raw = parts.headers.get("cf-connecting-ip")?.to_str().ok()?.trim();
            raw.parse::<IpAddr>().ok()
        }
        TrustedProxyHeader::XForwardedFor => {
            // Take the rightmost valid IP appended by the local trusted proxy (e.g. tailscaled)
            // so a client cannot spoof an earlier X-Forwarded-For entry.
            let raw = parts.headers.get("x-forwarded-for")?.to_str().ok()?;
            raw.rsplit(',')
                .map(str::trim)
                .find_map(|part| part.parse::<IpAddr>().ok())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::Request;

    #[test]
    fn xff_takes_rightmost_ip_to_prevent_spoofing() {
        let req = Request::builder()
            .header("x-forwarded-for", "1.1.1.1, 198.51.100.42")
            .body(())
            .unwrap();
        let (parts, _) = req.into_parts();
        let ip = extract_trusted_header(&parts, TrustedProxyHeader::XForwardedFor);
        assert_eq!(ip, Some("198.51.100.42".parse().unwrap()));
    }

    #[test]
    fn none_header_ignores_forwarded_headers() {
        let req = Request::builder()
            .header("x-forwarded-for", "198.51.100.42")
            .header("cf-connecting-ip", "198.51.100.42")
            .body(())
            .unwrap();
        let (parts, _) = req.into_parts();
        assert_eq!(extract_trusted_header(&parts, TrustedProxyHeader::None), None);
    }
}
