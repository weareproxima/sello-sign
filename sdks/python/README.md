# sello-sign

El cliente de Python del API de Sello Sign (`api.sign.sello.tax`, o el de su
propia instalación): firma y verifica documentos tributarios electrónicos y
administra las organizaciones del espacio, sus certificados, sus delegaciones
y sus claves, con una clave de API.

```sh
pip install sello-sign
```

Pide Python 3.11 o posterior y `httpx`. Tiene un cliente síncrono
(`SelloSign`) y uno para asyncio (`AsyncSelloSign`), con los mismos métodos.

## Uso

```python
from sello_sign import APIError, ProblemType, SelloSign

sign = SelloSign()  # lee SELLO_SIGN_API_KEY: sign_test_… o sign_prod_…
# Con su propia instalación: SelloSign(base_url="https://sign.example.com")

# La organización, por su id o su NIT; el documento, tal cual.
try:
    signed = sign.signatures.sign("06140101011011", dte)  # un dict: JSON
except APIError as e:
    if e.is_problem(ProblemType.CERTIFICATE_NOT_ACTIVE):
        print("Suba un certificado para este ambiente.")
    raise

sign.signatures.sign("3101123456", xml)  # un texto que empieza por <: XML

result = sign.verifications.verify("06140101011011", signature=signed["signature"])

for org in sign.organizations.list(relation="owned"):
    print(org["name"])
```

- **El espacio:** las rutas de un espacio van con `self`, el de la clave. Otro,
  con `SelloSign(workspace=…)` o `workspace=…` en una petición.
- **Su propia instalación:** su dirección, en `SelloSign(base_url=…)` o en
  `SELLO_SIGN_BASE_URL`; para una sola petición, `base_url=…, api_key=…`, con la
  clave de esa instalación. [Cómo instalarla](https://github.com/weareproxima/sello-sign/blob/main/docs/self-hosted.md)
  en su red, para firmar también sin internet.
- **El documento:** un `dict` se envía como JSON, con sus miembros en su orden
  y sin escapar lo que no es ASCII; un `str` o unos `bytes`, byte a byte, como
  XML si empiezan por `<` y como JSON si no.
- **Reintentos:** un `429` siempre; un `5xx` o una conexión caída, solo donde
  enviarlo otra vez no hace una segunda cosa (firmar, no). Respeta
  `Retry-After` hasta 60 segundos.
- **Errores:** `APIError` y sus subclases (`NotFoundError`, `ConflictError`,
  `UnprocessableEntityError`, `RateLimitError`…), con el problema en `problem`.
- **Páginas:** una lista es una página (`items`, `next_cursor`,
  `get_next_page()`), y recorrerla da todos los elementos.
- **`None`:** en un cambio, un argumento en `None` manda `null` (se borra) y
  uno que no se da no cambia. `from`, palabra reservada, es `from_`.

La referencia del API es su contrato, `GET /openapi.yaml` del propio API.

Licencia MIT.
