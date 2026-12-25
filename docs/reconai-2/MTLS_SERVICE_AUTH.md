# ReconAI 2.0 — Machine-Service Mutual TLS (mTLS) Architecture & Operations

> **Status:** Design complete; opt-in verification guard implemented in `server/src/middleware/authMiddleware.js` (`MTLS_REQUIRED=false` by default). **Local unit/integration tests do NOT prove production mTLS.** Real CA-signed client certificates and reverse-proxy TLS termination must be configured and tested in staging/production before enabling `MTLS_REQUIRED=true`.

## 1. Current State

Machine service principals (`CUSTOMER_AI`, `SHOP_AI`, `PAYMENT_CONTROLLER`) currently authenticate via:
1. `POST /api/auth/service-token` using `serviceId` + scrypt-verified `serviceSecret` (`timingSafeEqual`).
2. Short-lived signed JWT (`x-service-token` or `Authorization: Bearer`) checked against `ServicePrincipal.isActive` and `credentialVersion` on every protected request.

## 2. Target Production mTLS Topology

Terminate mTLS either directly at the Node.js HTTPS listener or at a trusted ingress reverse proxy (Nginx, Envoy, AWS ALB, or Cloudflare Authenticated Origin Pulls) on a private network:

```
Service Client (cert + key)
        │  TLS 1.3 Mutual Authentication
        ▼
Ingress / Reverse Proxy (validates client cert against ReconAI Internal CA + CRL/OCSP)
        │  Private mTLS/VPC link (strips spoofed inbound headers)
        ▼
ReconAI Express API (MTLS_REQUIRED=true)
        │  Checks req.socket.authorized OR trusted proxy verified headers
        ▼
ServicePrincipal Lookup + JWT Verification + RBAC + Tenant Scope
```

## 3. Environment Controls

| Variable | Default | Purpose |
|----------|---------|---------|
| `MTLS_REQUIRED` | `false` | When `true`, rejects `SERVICE` principals lacking verified mTLS client auth (`401`). |
| `MTLS_TRUST_PROXY_HEADERS` | `false` | Set `true` **only** when Express is unreachable except via a trusted reverse proxy that strips client-supplied `X-Client-Cert-Verify` / `X-Client-Cert-Fingerprint` headers and injects them after TLS verification. |

## 4. Certificate Lifecycle

### Provisioning
1. Operate a dedicated internal Root CA (offline, HSM/KMS-protected) and an Intermediate Issuing CA.
2. Issue one X.509 client certificate per `ServicePrincipal` with `CN=<serviceId>`, SAN URI `spiffe://reconai.internal/services/<serviceId>`, and Extended Key Usage `clientAuth` only.
3. Store private keys in a secrets manager (Vault / AWS Secrets Manager / GCP Secret Manager) or workload identity store; never commit keys to Git.

### Renewal
- Issue short-lived leaf certificates (30–90 days validity).
- Automate renewal via cert-manager / ACME / Vault PKI at 2/3 lifetime.

### Zero-Downtime Rotation
1. Support overlapping Issuing CA certs in the proxy trust bundle during rotation.
2. Issue a new leaf cert alongside `credentialVersion` increment on the `ServicePrincipal` only after the service reloads the new certificate.
3. Remove the old leaf cert / CA only after telemetry confirms zero active handshakes using the retiring fingerprint.

### Revocation
1. Configure CRL distribution or OCSP stapling at the ingress proxy.
2. For immediate incident revocation: disable `ServicePrincipal.isActive = false` and bump `credentialVersion` in MongoDB (immediately invalidates active JWTs on the next request regardless of proxy CRL cache TTL), and revoke the certificate serial number in the Issuing CA.

## 5. Verification Checklist (Staging / Production Only)

- [ ] Request without client cert to service-protected route returns `401`/TLS handshake failure.
- [ ] Request with expired or revoked client cert fails TLS handshake.
- [ ] Request with self-signed/untrusted CA cert fails TLS handshake.
- [ ] Direct client-spoofed `X-Client-Cert-Verify: SUCCESS` header is stripped by the proxy.
- [ ] Valid cert + rotated/disabled `ServicePrincipal` still fails closed (`401`).
