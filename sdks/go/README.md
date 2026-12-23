# sello-sign/sdks/go

El cliente de Go del API de Sello Sign (`api.sign.sello.tax`, o el de su propia
instalación): firma y verifica documentos tributarios electrónicos y administra
las organizaciones del espacio, sus certificados, sus delegaciones y sus
claves, con una clave de API.

```sh
go get github.com/weareproxima/sello-sign/sdks/go
```

Pide Go 1.24 o posterior y no tiene dependencias.

## Uso

```go
import sign "github.com/weareproxima/sello-sign/sdks/go"

client := sign.NewClient() // lee SELLO_SIGN_API_KEY: sign_test_… o sign_prod_…
// Con su propia instalación: sign.NewClient(sign.WithBaseURL("https://sign.example.com"))

// La organización, por su id o su NIT; el documento, tal cual.
signed, err := client.Signatures.Sign(ctx, "06140101011011", json.RawMessage(dte))
if sign.IsProblem(err, sign.ProblemCertificateNotActive) {
	// Suba un certificado para este ambiente.
}

v, err := client.Verifications.Verify(ctx, "06140101011011", sign.VerificationInput{Signature: signed.Signature})

for org, err := range client.Organizations.ListAutoPaging(ctx, &sign.OrganizationsListParams{
	Relation: sign.OrganizationsListRelationOwned,
}) {
	if err != nil {
		return err
	}
	fmt.Println(org.Name)
}
```

- **El espacio:** las rutas de un espacio van con `self`, el de la clave.
  Otro, con `sign.WithWorkspace(id)`, en el cliente o en una petición.
- **Su propia instalación:** su dirección, con `sign.WithBaseURL(url)` o en
  `SELLO_SIGN_BASE_URL`; para una sola petición, `sign.WithBaseURL(url)` y
  `sign.WithAPIKey(clave)`, con la clave de esa instalación.
  [Cómo instalarla](https://github.com/weareproxima/sello-sign/blob/main/docs/self-hosted.md)
  en su red, para firmar también sin internet.
- **El documento:** un `string` o un `[]byte` se envían byte a byte, como XML
  si empiezan por `<` y como JSON si no; un `json.RawMessage`, como JSON; otro
  valor, con `encoding/json` (sin escapar `<`, `>` ni `&`). Un `map` ordena sus
  claves: para conservar el orden del documento, su texto o una estructura.
- **Opciones:** cada operación toma, después de sus argumentos, las mismas
  `Option` que `NewClient` (`WithWorkspace`, `WithTimeout`,
  `WithMaxRetries`, `WithHeader`…).
- **Reintentos:** un `429` siempre; un `5xx` o una conexión caída, solo donde
  enviarlo otra vez no hace una segunda cosa (firmar, no). Respeta
  `Retry-After` hasta 60 segundos.
- **Errores:** un `*sign.Error`, con el problema del API en `Problem`; se
  compara con `sign.IsProblem(err, sign.Problem…)`.
- **`null`:** los miembros que se pueden borrar son `sign.Nullable[T]`:
  `sign.Null[string]()` manda `null`, `sign.Value(v)` un valor, y su valor
  cero no se manda.

La referencia del API es su contrato, `GET /openapi.yaml` del propio API.

Licencia MIT.
