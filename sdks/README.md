# SDK de Sello Sign

Los clientes del API de Sello Sign (`api.sign.sello.tax`, o el de su propia
instalación) en TypeScript, Go, Python, .NET y Rust. Con una clave de API de
un espacio firman y verifican documentos tributarios electrónicos —el JSON de
El Salvador y Honduras, el XML de los demás países— y administran las
organizaciones del espacio, sus certificados, sus delegaciones, sus claves y su
registro de firmas.

| Lenguaje   | Paquete                                          | Carpeta                    |
| ---------- | ------------------------------------------------ | -------------------------- |
| TypeScript | `@sello/sign` (npm)                              | [`typescript`](typescript) |
| Go         | `github.com/weareproxima/sello-sign/sdks/go`     | [`go`](go)                 |
| Python     | `sello-sign` (PyPI), que se importa `sello_sign` | [`python`](python)         |
| .NET (C#)  | `Sello.Sign` (NuGet)                             | [`dotnet`](dotnet)         |
| Rust       | `sello-sign` (crates.io)                         | [`rust`](rust)             |

Todavía no están publicados en sus registros.

## Licencia

Los SDK son **MIT** ([`LICENSE`](LICENSE)), a diferencia del resto de este
repositorio, que es AGPL-3.0.

## Lo mismo en cada lenguaje

- **Una clave, un ambiente.** La clave (`SELLO_SIGN_API_KEY`) es de un espacio
  —y, si se creó así, de una sola de sus organizaciones— y de un ambiente:
  `sign_test_…` es el de prueba y `sign_prod_…`, el de producción. El cliente
  dice cuál es, y la envía en `X-API-Key`.
- **Su propia instalación.** Sello Sign es open source: la dirección del API es
  la de su nube, `https://api.sign.sello.tax`, si no se da otra. Se da en el
  entorno (`SELLO_SIGN_BASE_URL`), al crear el cliente o en una sola petición, y
  gana la más cercana a la petición. Va con su clave: una clave solo vale en la
  instalación que la creó. Cómo instalarla en su red, para firmar también sin
  internet, en [`docs/self-hosted.md`](../docs/self-hosted.md).
- **El espacio es el de la clave.** Las rutas de un espacio
  (`/workspaces/{workspace_id}/…`) van con `self` —el espacio de la clave—, así
  que casi nunca hace falta nombrarlo; el cliente, o una petición, puede
  nombrar otro.
- **Firmar.** `signatures.sign(organización, documento)`: la organización es
  su id o su NIT (`X-Organization-Id`), y el documento va tal cual. Un valor
  JSON se envía como `application/json`, con sus miembros en su orden; un
  texto, o sus bytes, byte a byte: como `application/xml` si empieza por `<` y
  como `application/json` si no. Firmar no se reintenta tras un `5xx` ni una
  conexión caída: podría contar dos firmas.
- **Verificar.** `verifications.verify(organización, { signature })`, que no
  guarda nada ni cuenta en el uso.
- **Reintentos.** Hasta 2 por defecto: un `429` siempre, y un `5xx` o una
  conexión caída solo donde enviarlo otra vez no hace una segunda cosa (las
  lecturas, los cambios, los borrados, verificar y crear una organización, que
  responde la que ya hay). Respeta `Retry-After` hasta 60 segundos: un
  `429 rate-limited` (las firmas por minuto) se reintenta; uno
  `monthly-limit-reached`, que espera al mes siguiente, no.
- **Errores.** Un error del API trae su problema (RFC 9457): su `type`, que se
  compara con las constantes de los tipos de problema
  (`organization-not-found`, `certificate-not-active`, `invalid-document`…), y
  los miembros de un límite (`limit`, `applies_to`, `environment`,
  `resets_at`).
- **Listas.** Las que crecen (organizaciones, claves y registro de firmas) van
  por páginas: una página, o todos los elementos de todas, pidiendo cada una
  con el `next_cursor` de la anterior.
- **Lo que se borra de un cambio.** En un `PATCH`, un miembro que se deja
  fuera no cambia y uno en `null` se borra (`contact_email`).

El SDK cubre las rutas que acepta una clave de API: no las del panel (las que
solo aceptan su token), ni las de billing, ni el servidor MCP. La referencia
del API, con cada operación y cada campo, es su contrato,
[`contracts/openapi.yaml`](../contracts/openapi.yaml), que sirve también el
propio API en `GET /openapi.yaml`; su forma, en
[`contracts/README.md`](../contracts/README.md).
