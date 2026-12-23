# sello-sign

El cliente de Rust del API de Sello Sign (`api.sign.sello.tax`, o el de su
propia instalación): firma y verifica documentos tributarios electrónicos y
administra las organizaciones del espacio, sus certificados, sus delegaciones
y sus claves, con una clave de API.

```sh
cargo add sello-sign
```

Es asíncrono, con `tokio` y `reqwest` (con `rustls`).

## Uso

```rust
use futures_util::TryStreamExt;
use sello_sign::{problem_types, Client, Document, VerificationInput};

let client = Client::new()?; // lee SELLO_SIGN_API_KEY: sign_test_… o sign_prod_…
// Con su propia instalación: Client::builder().base_url("https://sign.example.com").build()?

// La organización, por su id o su NIT; el documento, tal cual.
let signed = match client.signatures().sign("06140101011011", dte_text).await {
    Err(e) if e.is_problem(problem_types::CERTIFICATE_NOT_ACTIVE) => {
        return Err("Suba un certificado para este ambiente.".into())
    }
    other => other?,
};
client.signatures().sign("3101123456", Document::xml(xml)).await?;

let result = client
    .verifications()
    .verify("06140101011011", &VerificationInput { signature: signed.signature, environment: None })
    .await?;

let mut orgs = client.organizations().list(Default::default()).into_stream();
while let Some(org) = orgs.try_next().await? {
    println!("{}", org.name);
}
```

- **El espacio:** las rutas de un espacio van con `self`, el de la clave.
  Otro, con `Client::builder().workspace(id)` o `.workspace(id)` en una
  petición.
- **Su propia instalación:** su dirección, con `Client::builder().base_url(url)`
  o en `SELLO_SIGN_BASE_URL`; para una sola petición, `.base_url(url)` y
  `.api_key(clave)`, con la clave de esa instalación.
  [Cómo instalarla](https://github.com/weareproxima/sello-sign/blob/main/docs/self-hosted.md)
  en su red, para firmar también sin internet.
- **El documento:** un `&str`, un `String` o un `Vec<u8>` se envían byte a
  byte, como XML si empiezan por `<` y como JSON si no; `Document::json(&v)`,
  como JSON, y `Document::xml` y `Document::raw_json`, lo que dicen. Un
  `serde_json::Value` ordena sus claves (salvo con `preserve_order`): para
  conservar el orden del documento, su texto o una estructura.
- **Reintentos:** un `429` siempre; un `5xx` o una conexión caída, solo donde
  enviarlo otra vez no hace una segunda cosa (firmar, no). Respeta
  `Retry-After` hasta 60 segundos.
- **Errores:** `Error::Api`, con el problema del API en `problem`; se compara
  con `error.is_problem(problem_types::…)`.
- **`null`:** los miembros que se pueden borrar son `Option<Option<T>>`:
  `Some(None)` manda `null`, `Some(Some(v))` un valor, y `None` no se manda.

La referencia del API es su contrato, `GET /openapi.yaml` del propio API.

Licencia MIT.
