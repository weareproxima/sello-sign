# Sello Sign en su propia red

Cómo instalar el API de Sello Sign en su servidor, o en la red de su negocio,
para firmar también cuando no hay internet. Los [SDK](../sdks/README.md) lo
llaman igual que a la nube: solo cambian la dirección y la clave.

- **Sin internet funciona** todo lo de Sign: firmar, verificar y administrar
  las organizaciones y sus certificados. El API abre el certificado y firma en
  su propio proceso, con su Postgres al lado.
- **Sin internet no se transmite.** Sign firma; enviar el documento a la
  administración tributaria es de su sistema, cuando vuelva la conexión y con
  las reglas de contingencia de su país.
- **El panel no va incluido.** El espacio y sus claves se crean con la consola
  del API; lo demás, con una clave.

## Instalarlo

Pide Docker con Compose —o Podman, con los mismos comandos: `podman compose`—
y, la primera vez, internet, para construir la imagen. En Windows, siga estos
pasos desde WSL.

```sh
git clone https://github.com/weareproxima/sello-sign.git
cd sello-sign/self-hosted
cp .env.example .env
```

En `.env` van dos secretos:

- `SIGN_SECRETS_KEY`, de `openssl rand -base64 32`: cifra los certificados.
  **Sin ella hay que volver a cargarlos todos**; guarde una copia fuera de la
  máquina.
- `POSTGRES_PASSWORD`, de `openssl rand -hex 24`.

```sh
docker compose up -d
curl http://127.0.0.1:4441/health
```

Los contenedores vuelven solos cuando la máquina se reinicia, si Docker
arranca con ella (con Podman, `systemctl enable podman-restart`).

**Si la máquina nunca tiene internet,** construya las imágenes en otra del
mismo procesador y llévelas en un archivo:

```sh
# En la que tiene internet
docker compose build
docker compose pull postgres
docker save -o sello-sign.tar sello-sign-api postgres:17-alpine # con Podman, save -m
# En la otra, con esta misma carpeta
docker load -i sello-sign.tar
docker compose up -d
```

Con Podman, `-m` no es opcional: sin él guarda una sola de las dos imágenes, y
no avisa.

## El espacio, sus claves y el certificado

Una clave es de un ambiente, `test` o `prod`, y se muestra una sola vez. Haga
una para administrar y otra, que solo firma, para sus programas:

```sh
# Imprime el id del espacio
docker compose exec api /api workspace create -name "Mi empresa" -country SV

docker compose exec api /api key create -workspace <id> -environment prod -name administracion
docker compose exec api /api key create -workspace <id> -environment prod -name caja -scopes sign
```

Con la de administrar, la organización —el contribuyente— y su certificado,
que queda activo al subirlo:

```sh
API=http://127.0.0.1:4441
CLAVE=sign_prod_…

# Responde la organización, con su id
curl -X POST $API/workspaces/self/organizations -H "X-API-Key: $CLAVE" \
  -H 'Content-Type: application/json' \
  -d '{"name":"Mi empresa","tax_id":"0614-010101-101-1","country":"SV"}'

# "password" es el PIN de un .p12; un certificado de El Salvador no lo lleva
curl -X POST $API/workspaces/self/organizations/<id>/certificates \
  -H "X-API-Key: $CLAVE" -H 'Content-Type: application/json' \
  -d "{\"environment\":\"prod\",\"file\":\"$(base64 < certificado.crt | tr -d '\n')\"}"
```

## Apuntar el SDK

La dirección se da en tres lugares, y gana el más cercano a la petición. Va con
su clave, porque una clave solo vale en la instalación que la creó: la de la
nube responde `401` en la suya, y al revés.

|            | Al crear el cliente                                       | En una llamada                           |
| ---------- | --------------------------------------------------------- | ---------------------------------------- |
| TypeScript | `new SelloSign({ baseURL, apiKey })`                      | `{ baseURL, apiKey }`                    |
| Go         | `sign.NewClient(sign.WithBaseURL(u), sign.WithAPIKey(k))` | las mismas opciones                      |
| Python     | `SelloSign(base_url=u, api_key=k)`                        | `base_url=u, api_key=k`                  |
| .NET       | `new SelloSignClientOptions { BaseUrl, ApiKey }`          | `new RequestOptions { BaseUrl, ApiKey }` |
| Rust       | `Client::builder().base_url(u).api_key(k)`                | `.base_url(u).api_key(k)`                |

El tercero es el entorno, sin tocar el código: `SELLO_SIGN_BASE_URL` y
`SELLO_SIGN_API_KEY`.

**Firme siempre con la suya**, haya internet o no: es un solo camino, que se
prueba todos los días, y el certificado está en un solo lugar.

Si prefiere la nube y usar la suya solo cuando no haya conexión, cargue el
certificado en las dos y llame a la segunda cuando la primera no responda:

```ts
import { APIConnectionError, SelloSign } from '@sello/sign'

const sign = new SelloSign({ timeout: 5_000 }) // la nube

async function firmar(nit: string, dte: object) {
	try {
		return await sign.signatures.sign(nit, dte)
	} catch (e) {
		// Un error del API (APIError) no es falta de conexión: firmar en la
		// otra no lo arregla.
		if (!(e instanceof APIConnectionError)) throw e
		return await sign.signatures.sign(nit, dte, {
			baseURL: 'http://127.0.0.1:4441',
			apiKey: process.env.CLAVE_LOCAL,
		})
	}
}
```

La falta de conexión es, en Python, `APIConnectionError`; en .NET,
`SelloSignConnectionException`; en Rust, `Error::Connection` y
`Error::Timeout`, y en Go, un error que no sea un `*sign.Error`.

Baje el `timeout` del cliente, que es de 60 segundos: es lo que espera la caja
cuando la red está, pero no responde. Si la respuesta de la nube se perdió en
el camino, esa firma ya contó en su uso.

## Desde otras máquinas de la red

`SIGN_LISTEN` es `127.0.0.1:4441`, que solo alcanzan los programas de la misma
máquina. Para los demás, ponga ahí su dirección en la red
(`192.168.1.20:4441`), que tiene que ser fija, y repita `docker compose up -d`.

Así la clave y los documentos viajan sin cifrar por esa red. Si no es de
confianza, deje `127.0.0.1` y ponga delante un proxy con TLS (Caddy, nginx).

## Mantenerlo

- **Respaldo.** La base, y aparte `SIGN_SECRETS_KEY`: una sin la otra no
  recupera los certificados.

  ```sh
  docker compose exec -T postgres pg_dump -U sign -Fc sign > sign.dump
  # Para restaurarlo, con la misma SIGN_SECRETS_KEY en .env: en una base
  # vacía, que el API migra al arrancar si el respaldo es de antes
  docker compose stop api
  docker compose exec -T postgres dropdb -U sign --force sign
  docker compose exec -T postgres createdb -U sign sign
  docker compose exec -T postgres pg_restore -U sign -d sign < sign.dump
  docker compose start api
  ```

- **Vencimientos.** Sello Sign avisa por correo 30, 7 y 1 días antes de que
  venza un certificado, y cuando venció. Sin el panel no hay a quien escribirle
  en el espacio, pero sí al contacto de cada organización (`contact_email`, al
  crearla o en `PATCH /workspaces/self/organizations/{id}`). Para que salgan,
  ponga en `.env` por dónde enviar y desde qué dirección, y repita
  `docker compose up -d`, que es cuando el API las lee:

  ```sh
  # 465 con TLS; si su servidor solo ofrece el 587, smtp://…:587
  SMTP_URL=smtps://avisos%40miempresa.com:<contraseña>@smtp.miempresa.com:465
  EMAIL_FROM=avisos@miempresa.com
  ```

  Es una URL: en el usuario y en la contraseña, lo que no sea una letra o un
  número va codificado (`@` es `%40`, `/` es `%2F`, `#` es `%23`, `?` es `%3F`,
  `%` es `%25`, `$` es `%24` y un espacio, `%20`). Con una que no se entiende,
  el API no arranca y lo dice en sus logs. Hágalo antes de poner los contactos:
  sin `SMTP_URL`, el aviso se escribe en los logs y se da por enviado.

  Sin correo, revise `certificates.prod.not_after` en
  `GET /workspaces/self/organizations`: con el certificado vencido, firmar
  responde `409 certificate-expired`.

- **Lo que no se firmó.** El registro guarda también cada intento que falló,
  con su motivo: `GET /workspaces/self/signatures?status=failed`, con una clave
  que tenga `logs:read` (`-scopes sign,logs:read` al crearla). Sin
  `SIGN_LOG_RETENTION_DAYS`, el registro no se borra nunca.
- **El reloj.** La validez del certificado y, en los países que firman con
  XAdES, la hora de la firma salen del reloj de la máquina. Sin internet no se
  corrige solo: revíselo.
- **Actualizar.** `git pull` y `docker compose up -d --build`, con un respaldo
  antes. Las migraciones se aplican al arrancar.
- **Los países.** `SIGN_COUNTRIES` en `.env`, si no son los de por defecto.
  Honduras firma de forma provisional y solo si se nombra
  ([`deploy.md`](deploy.md), «Honduras, provisional»).
