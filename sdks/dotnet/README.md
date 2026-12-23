# Sello.Sign

El cliente de .NET del API de Sello Sign (`api.sign.sello.tax`, o el de su
propia instalación): firma y verifica documentos tributarios electrónicos y
administra las organizaciones del espacio, sus certificados, sus delegaciones
y sus claves, con una clave de API.

```sh
dotnet add package Sello.Sign
```

Pide .NET 8 o posterior y no tiene dependencias.

## Uso

```csharp
using System.Text.Json.Nodes;
using Sello.Sign;

using var sign = new SelloSignClient(); // lee SELLO_SIGN_API_KEY: sign_test_… o sign_prod_…
// Con su propia instalación: new SelloSignClient(new SelloSignClientOptions { BaseUrl = "https://sign.example.com" })

// La organización, por su id o su NIT; el documento, tal cual.
try
{
    var signed = await sign.Signatures.SignAsync("06140101011011", JsonNode.Parse(dte)!);
    var result = await sign.Verifications.VerifyAsync("06140101011011", new VerificationInput { Signature = signed.Signature });
}
catch (SelloSignApiException e) when (e.IsProblem(ProblemTypes.CertificateNotActive))
{
    Console.WriteLine("Suba un certificado para este ambiente.");
}

await sign.Signatures.SignAsync("3101123456", xml); // un texto que empieza por <: XML

await foreach (var org in sign.Organizations.ListAutoPagingAsync(new OrganizationsListParams { Relation = OrganizationsListRelation.Owned }))
    Console.WriteLine(org.Name);
```

- **El espacio:** las rutas de un espacio van con `self`, el de la clave.
  Otro, con `SelloSignClientOptions.Workspace` o `RequestOptions.Workspace`.
- **Su propia instalación:** su dirección, en `SelloSignClientOptions.BaseUrl` o
  en `SELLO_SIGN_BASE_URL`; para una sola petición, `RequestOptions.BaseUrl` y
  `RequestOptions.ApiKey`, con la clave de esa instalación.
  [Cómo instalarla](https://github.com/weareproxima/sello-sign/blob/main/docs/self-hosted.md)
  en su red, para firmar también sin internet.
- **El documento:** un `string` o un `byte[]` se envían byte a byte, como XML
  si empiezan por `<` y como JSON si no; otro valor —un `JsonNode`, un
  `JsonElement`, un objeto— se serializa con `System.Text.Json`, con sus
  miembros en su orden.
- **Reintentos:** un `429` siempre; un `5xx` o una conexión caída, solo donde
  enviarlo otra vez no hace una segunda cosa (firmar, no). Respeta
  `Retry-After` hasta 60 segundos.
- **Errores:** `SelloSignApiException`, con el problema del API en `Problem`
  y su tipo en `Type` (compárelo con `ProblemTypes`).
- **`null`:** los miembros que se pueden borrar son `Optional<T>`:
  `Optional<string>.Null` manda `null`, un valor se asigna tal cual, y sin
  asignar no se manda.

La referencia del API es su contrato, `GET /openapi.yaml` del propio API.

Licencia MIT.
