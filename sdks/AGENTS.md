# sdks

Los SDK de Sello Sign para quienes lo integran con una clave de API:
TypeScript (`@sello/sign`), Go (`github.com/weareproxima/sello-sign/sdks/go`),
Python (`sello-sign`), .NET (`Sello.Sign`) y Rust (`sello-sign`). Son **MIT**,
a diferencia del resto del repositorio (AGPL-3.0), y no importan nada de fuera
de `sdks/`. Qué hace cada uno, en el [`README.md`](README.md). Copian el diseño
de los SDK de la plataforma de Sello (`sdks/` del monorepo `sello`), adaptado a
lo que el API de Sign tiene distinto.

## Qué se genera y qué no

El contrato es [`contracts/openapi.yaml`](../contracts/openapi.yaml).
`codegen/` (Bun, sin dependencias) lo lee y escribe, en cada lenguaje, los
tipos y los métodos de las operaciones que toma una clave (`codegen/ir.ts`: las
que aceptan `apiKey`, sin las de `MCP`):

| Lenguaje   | Generado                                          | A mano                              |
| ---------- | ------------------------------------------------- | ----------------------------------- |
| TypeScript | `typescript/src/generated/*.ts`                   | `typescript/src/*.ts`               |
| Go         | `go/*.gen.go`                                     | el resto de `go/`                   |
| Python     | `python/src/sello_sign/types.py`, `_resources.py` | el resto de `python/src/sello_sign` |
| .NET       | `dotnet/src/Sello.Sign/Generated/*.g.cs`          | el resto de `dotnet/src/Sello.Sign` |
| Rust       | `rust/src/types.rs`, `resources.rs`               | el resto de `rust/src`              |

Lo generado no se edita: se cambia el contrato o el emisor de su lenguaje
(`codegen/<lenguaje>.ts`) y, desde la raíz del repositorio (después de
`bun install`, que trae Prettier):

```sh
bun sdks/codegen/main.ts            # escribe
bun sdks/codegen/main.ts --check    # falla si algo no es lo que da el contrato
```

Formatea con el Prettier de la raíz, `gofmt` y `rustfmt`, que tienen que estar
en el `PATH` (sin Rust instalado: `nix shell nixpkgs#rustfmt -c bun …`).

Del contrato salen los nombres de los métodos (`x-scalar-method`,
`recurso.método`, que un cambio del contrato pone en cada operación nueva que
acepte una clave, o `ir.ts` falla), los tipos de problema (`x-extensible-enum`
de `Problem.type`, que una prueba del API compara con los que responden sus
rutas: `TestProblemTypesAreTheContracts`) y los valores de cada enum: una
operación, un tipo de problema o un valor nuevo llega a los cinco SDK al
regenerarlos. Lo que el contrato no dice lo decide `ir.ts`: qué `POST` se
pueden reintentar (`SAFE_POSTS`), el argumento de cada cabecera
(`HEADER_ARGS`: `X-Organization-Id` es `organization`) y el nombre de los
cuerpos y las respuestas que el contrato escribe en línea (`BODIES`,
`ANSWERS`; una lista es `<Elemento>List`, o `<Elemento>Page` si va por
páginas). `{workspace_id}` no es un argumento: lo llena el cliente, con `self`
o el espacio que se le dé.

## Comprobarlos

Cada uno tiene sus pruebas contra un Sign simulado: la clave en `X-API-Key`,
el `User-Agent`, la dirección y la clave de una sola petición, el espacio
`self` y otro, la organización en
`X-Organization-Id`, el documento JSON o XML tal cual, lo que se reintenta y lo
que no (firmar tras un `500`, un `429` con `Retry-After`, el límite del mes),
los errores con su tipo, las páginas por `next_cursor`, las rutas escapadas y
los miembros que se mandan como `null`. Sign no tiene intercambios grabados
(los goldens de la plataforma), así que no hay prueba de conformidad estricta.

```sh
cd sdks/typescript && bun install && bunx tsc --noEmit && bun test
cd sdks/go && go vet ./... && go test ./...
cd sdks/python && pip install -e . mypy && mypy && python -m unittest discover -s tests -t .
cd sdks/dotnet/tests/Sello.Sign.Tests && dotnet test
cd sdks/rust && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
```

Sin .NET ni Rust instalados, con Nix y sin instalar nada:
`nix shell nixpkgs#dotnet-sdk_10 -c dotnet test` (con `DOTNET_CLI_HOME`,
`NUGET_PACKAGES` y `TMPDIR` en una carpeta temporal) y
`nix shell nixpkgs#cargo nixpkgs#rustc nixpkgs#clippy nixpkgs#rustfmt -c cargo test`.

El workflow `sdks` (`.github/workflows/sdks.yml`) corre todo eso y el
`--check` cuando cambian `sdks/` o el contrato.

## Trampas

- **Nada de fuera de `sdks/`:** ningún paquete importa código del API ni del
  panel, y la licencia de cada paquete es la de `sdks/LICENSE`.
- **TypeScript no es un workspace del repositorio:** `sdks/typescript` tiene su
  `bun.lock`, para que sus dependencias no toquen las del panel. Su
  `typecheck` no está en el de la raíz.
- **El documento va tal cual:** la firma de El Salvador y la de Honduras son
  un JWS sobre el JSON que llega, con sus miembros en su orden. Cada SDK lo
  escribe sin reordenarlo ni escapar más de lo que JSON pide (Go, sin
  `SetEscapeHTML`; .NET, con `UnsafeRelaxedJsonEscaping`; Python, con
  `ensure_ascii=False`), y un texto lo manda byte a byte. En Go, un `map` y,
  en Rust, un `serde_json::Value` ordenan sus claves: para conservar el orden,
  el texto o una estructura.
- **Nombres en .NET:** `Environment` y `ProblemDetails` chocan con
  `System.Environment` y el de ASP.NET, así que ahí son `SignEnvironment` y
  `ApiProblem` (`RENAMES` de `codegen/dotnet.ts`); las excepciones llevan
  `SelloSign` delante, para no chocar con las del SDK de la plataforma.
- **`from`:** es palabra reservada en Python, así que el argumento de las
  consultas que lo llevan es `from_`.
- **Las versiones** (`0.1.0`) están en el manifiesto de cada paquete y en su
  constante (`VERSION` en TypeScript y Go, `__version__` en Python,
  `SelloSignClient.Version` en .NET; Rust la lee de `Cargo.toml`): cambian
  juntas.

## Publicar (pendiente)

Ninguno está publicado. Lo que pide:

- Los nombres en los registros (libres el 2026-12-17): `@sello/sign` en npm (la
  organización `sello`), `sello-sign` en PyPI, `Sello.Sign` en NuGet y
  `sello-sign` en crates.io, y sus tokens como secretos del repositorio.
- El módulo de Go sale de este repositorio, con etiquetas `sdks/go/vX.Y.Z`.
