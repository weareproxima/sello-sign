# @sello/sign

El cliente de TypeScript del API de Sello Sign (`api.sign.sello.tax`, o el de
su propia instalación): firma y verifica documentos tributarios electrónicos y
administra las organizaciones del espacio, sus certificados, sus delegaciones y
sus claves, con una clave de API.

```sh
npm install @sello/sign
```

Funciona en Node 20.3 o posterior, Bun, Deno y los Workers, con su `fetch`, y
no tiene dependencias.

## Uso

```ts
import { SelloSign } from '@sello/sign'

const sign = new SelloSign() // lee SELLO_SIGN_API_KEY: sign_test_… o sign_prod_…
// Con su propia instalación: new SelloSign({ baseURL: 'https://sign.example.com' })

// La organización, por su id o su NIT; el documento, tal cual.
const { signature } = await sign.signatures.sign('06140101011011', dte) // un objeto JSON
await sign.signatures.sign('3101123456', xml) // un texto que empieza por <: XML

const { valid } = await sign.verifications.verify('06140101011011', {
	signature,
})

for await (const org of sign.organizations.list({ relation: 'owned' })) {
	console.log(org.name, org.certificates.prod?.not_after)
}
```

- **El espacio:** las rutas de un espacio van con `self`, el de la clave. Otro,
  con `new SelloSign({ workspace })` o `{ workspace }` en una petición.
- **Su propia instalación:** su dirección, en `new SelloSign({ baseURL })` o en
  `SELLO_SIGN_BASE_URL`; para una sola petición, `{ baseURL, apiKey }`, con la
  clave de esa instalación. [Cómo instalarla](https://github.com/weareproxima/sello-sign/blob/main/docs/self-hosted.md)
  en su red, para firmar también sin internet.
- **El documento:** un objeto se envía con `JSON.stringify`, con sus miembros
  en su orden; un texto o un `Uint8Array`, byte a byte, como XML si empieza por
  `<` y como JSON si no.
- **Reintentos:** un `429` siempre; un `5xx` o una conexión caída, solo donde
  enviarlo otra vez no hace una segunda cosa (firmar, no). Respeta
  `Retry-After` hasta 60 segundos.
- **Errores:** `APIError` y sus subclases (`NotFoundError`, `ConflictError`,
  `UnprocessableEntityError`, `RateLimitError`…), con el problema del API en
  `problem` y su tipo en `type`:

  ```ts
  try {
  	await sign.signatures.sign(nit, dte)
  } catch (e) {
  	if (e instanceof APIError && e.is(ProblemTypes.CertificateNotActive))
  		console.log('Suba un certificado para este ambiente.')
  }
  ```

- **Páginas:** `await` da una página (`items`, `nextCursor`,
  `getNextPage()`); `for await`, todos los elementos.
- **`null`:** en un cambio, un miembro en `null` se borra
  (`{ contact_email: null }`) y uno que no está no cambia.

La referencia del API es su contrato, `GET /openapi.yaml` del propio API.

Licencia MIT.
