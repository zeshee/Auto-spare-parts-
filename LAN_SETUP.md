# LAN access

LAN use has not been physically tested. This version does not yet meet the production security bar for exposing financial records to other devices.

The host can bind with `HOST=0.0.0.0`; clients use the host's LAN IP and port. The app does not configure TLS certificates. For a trusted private-network HTTP deployment, sessions use HttpOnly/SameSite cookies; behind a configured TLS endpoint, set `COOKIE_SECURE=true`. Do not expose the port to public networks. TLS/reverse-proxy setup and physical multi-device access have not been tested.

For a future Windows Firewall rule, use an administrator PowerShell window and scope the inbound rule to the private/local subnet and selected application port only. Do not expose the port on a public profile or forward it from the router. No firewall command is provided as a ready-to-run instruction because TLS and deployment protections are not yet implemented.

No multi-device synchronization, Windows service installation, or physical LAN acceptance test is claimed.
