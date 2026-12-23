# Sello Sign

El firmador de documentos tributarios electrónicos de [Sello](https://sello.tax):
JWS en El Salvador; XMLDSig o XAdES en República Dominicana, Costa Rica, Panamá,
Guatemala, Ecuador, Bolivia, Perú, Colombia, Uruguay y Brasil. Honduras firma
desde el 2026-12-14 un JWS sobre su JSON —la Factura, las notas de crédito y de
débito y la anulación—, provisional hasta los protocolos tecnológicos de la SAR,
solo en las instalaciones que lo activan (`SIGN_COUNTRIES`). Open source
(AGPL-3.0).

En reconstrucción: el API en Go (`apps/api`) y el panel en TanStack Start
(`apps/panel`). Ver [`AGENTS.md`](AGENTS.md) y [`docs/rebuild.md`](docs/rebuild.md).

Sus SDK, para integrarlo con una clave de API en TypeScript, Go, Python, .NET y
Rust, están en [`sdks/`](sdks/README.md), con su propia licencia, MIT.

Para firmar en su propia red, también sin internet,
[`docs/self-hosted.md`](docs/self-hosted.md).
