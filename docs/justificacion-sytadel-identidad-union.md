# Sytadel como capa de identidad única de la Unión Uruguaya

**Documento para la dirigencia.** Justifica por qué conviene que **todos los
sistemas de la Unión** (CRM de oyentes, Estudios Bíblicos, integraciones con IA,
y los que vengan) autentiquen contra **una sola plataforma de identidad propia —
Sytadel—** en lugar de contratar un servicio de login externo.

> Precios: relevados de las páginas oficiales de cada proveedor en **diciembre de
> 2026**. Los precios de terceros cambian; las cifras llevan su fuente.

---

## Resumen ejecutivo

La recomendación es adoptar **Sytadel como la capa de identidad única** de la
Unión. Y conviene ser claro de entrada sobre el motivo, porque **no es el costo**:

> A la escala de la Unión (decenas a pocos cientos de personas que inician
> sesión), **casi todos los servicios de login externos son gratis o casi**. El
> argumento no es "sale más barato" — en costo directo es prácticamente empate.

El motivo es **control, integración y sostenibilidad a largo plazo**:

1. **Una sola identidad para todos los sistemas**, sin pagarle a un proveedor
   externo por usuario ni por cada sistema conectado.
2. **Propiedad y soberanía de los datos de identidad** de la Unión, sin depender
   de un tercero que pueda cambiar precios, condiciones o discontinuar el servicio.
3. Las capacidades que un ecosistema multi-sistema necesita —inicio de sesión
   compartido entre apps, cuentas de servicio para automatizaciones, acceso por
   rol, passkeys— **vienen incluidas**, mientras los proveedores externos las
   cobran como extras que encarecen rápido.

---

## Qué necesita la Unión de su identidad

No es "un login". Es la **puerta de entrada común** a un ecosistema que crece:

- **Varios sistemas, una sola cuenta por persona.** Un pastor, un instructor o un
  operador entra con las mismas credenciales al CRM, a Estudios Bíblicos y a lo
  que se sume, sin multiplicar usuarios ni contraseñas.
- **Acceso por rol y por alcance** (instructor, pastor, campo, unión…), coherente
  entre sistemas.
- **Automatizaciones seguras** (crons, integraciones, asistentes de IA que leen
  datos) que necesitan autenticarse **sin una persona detrás**.
- **Seguridad moderna**: passkeys (FaceID / huella / Windows Hello), rotación de
  llaves, revocación de sesiones.
- **Residencia y propiedad de los datos** de las personas de la Unión.
- **Un camino hacia "confianza cero" (zero-trust)** a medida que el ecosistema
  crezca.

---

## Las opciones

1. **Servicio de login externo gestionado** — Supabase Auth, Auth0, Clerk, AWS
   Cognito. Alguien más opera la identidad; se paga por uso.
2. **Software libre autogestionado** — Keycloak. Gratis como software; la Unión
   opera la infraestructura.
3. **Sytadel — producto propio, autogestionado y hecho a medida** del ecosistema
   de la Unión.

---

## Comparación de costos (mensual, por cantidad de personas que inician sesión)

"Gratis" = dentro del cupo gratuito del proveedor. Las filas autogestionadas son
**planas**: no crecen con la cantidad de usuarios.

| Opción | 10 | 100 | 1.000 | 10.000 | 50.000 |
|---|---|---|---|---|---|
| Supabase Auth (gratis ≤50k) | Gratis | Gratis | Gratis | Gratis | Gratis¹ |
| Auth0 B2C (gratis ≤25k, luego por tramos) | Gratis | Gratis | Gratis | Gratis | Cotización empresarial (~US$3.500²) |
| Clerk (gratis ≤50k) | Gratis | Gratis | Gratis | Gratis | Gratis¹ |
| AWS Cognito Essentials (gratis ≤10k) | Gratis | Gratis | Gratis | Gratis | ~US$600 |
| Keycloak (autogestionado, plano) | ~US$15–40 | ~US$15–40 | ~US$15–40 | ~US$15–40 | ~US$15–40 |
| **Sytadel en Render (autogestionado, plano)** | **~US$13–26** | **~US$13–26** | **~US$13–26** | **~US$13–26** | **~US$13–26** |

<sub>¹ Dentro del cupo gratuito, pero en producción se suele estar en el plan pago
plano de ~US$25/mes (soporte, sin pausas). ² Cifra de un tercero, sin confirmar
en la página oficial. Fuentes: supabase.com/pricing, auth0.com/pricing,
clerk.com/pricing, idppricing.com (Cognito), render.com/pricing — dic. 2026.</sub>

**Lectura honesta:** por debajo de ~10.000 usuarios **el precio de lista casi no
diferencia**. La Unión está muy por debajo de ese número. Entonces el costo **no
decide** — lo que decide son las capacidades y el control.

> A esto se suma, en el modelo de Sytadel, un **cargo por prestación de servicio y
> mantenimiento** (lo define el proveedor de Sytadel). Aun sumándolo, el total se
> mantiene competitivo, porque los gestionados **también** cobran por las
> capacidades de abajo —y atan a la Unión a su precio por usuario.

---

## Dónde los externos empiezan a cobrar (y Sytadel no)

Las features que un ecosistema multi-sistema **sí** usa son justo las que los
proveedores externos facturan aparte:

| Capacidad que la Unión necesita | En servicios externos | En Sytadel |
|---|---|---|
| **Inicio de sesión compartido entre apps** (SSO) | Pago por usuario/conexión (Supabase US$0,015/usuario-SSO; Clerk US$75/mes por conexión; Auth0 según plan) | **Incluido** — es el diseño base |
| **Cuentas de servicio / tokens de automatización** (crons, IA) | Auth0 las tarifa duro (US$10 cada 2.500 tokens, hasta US$1.200); Cognito también | **Incluido** (service accounts) |
| **Múltiples sistemas/organizaciones aisladas** (multi-tenant) | Auth0 limita por plan; Clerk US$1/organización + extra de US$100/mes | **Incluido** (multi-tenant nativo) |
| **Passkeys / MFA avanzado** | Supabase MFA por teléfono US$75/mes; en Auth0/Cognito gatillado por plan | **Incluido** (WebAuthn: FaceID/huella/Windows Hello) |
| **Servidor OAuth propio** (para asistentes de IA / MCP y futuras integraciones) | No es estándar; o no existe o es empresarial | **Incluido** (servidor OAuth 2.1 propio) |

> Todas estas capacidades **ya están implementadas y en producción** en Sytadel:
> multi-tenant, llaves RS256 con rotación, servidor OAuth 2.1, passkeys, rotación
> de sesiones con revocación, cuentas de servicio, roles y control por sistema.

---

## Por qué Sytadel, y no un servicio externo

- **Sin atadura ni sorpresas de precio.** Un proveedor externo puede subir
  tarifas o cambiar condiciones de un día para otro (le pasó a AWS Cognito, que
  rehízo su modelo de precios y recortó el cupo gratuito). La identidad de la
  Unión no debería quedar rehén de la decisión comercial de un tercero.
- **Propiedad de los datos.** Las cuentas y credenciales de las personas de la
  Unión quedan bajo su ecosistema, no en la base de datos de una empresa externa.
- **Un identidad para todo, sin multiplicar costos.** Cada sistema nuevo que se
  conecta a Sytadel **no agrega una factura** nueva de login.
- **Hecho a la medida de la Unión** (sus roles, su jerarquía, sus sistemas), no
  un producto genérico al que haya que amoldarse.

## Por qué Sytadel, y no Keycloak (el software libre)

Keycloak es gratis y capaz, y es la alternativa más honesta a considerar. Pero:

- Es **pesado y genérico** (plataforma Java, mayor consumo, más operación), y no
  conoce el dominio de la Unión.
- Autogestionarlo tiene **el mismo costo de mantenimiento** que lo propio, pero
  **sin el encaje a medida** ni la integración ya hecha con los sistemas de la
  Unión.
- Sytadel es más liviano, está **hecho para este ecosistema** y **ya integrado**.

---

## La contra honesta: el costo real de lo propio

Tener identidad propia implica una responsabilidad que un servicio externo
asumiría por nosotros: **mantenimiento, seguridad y disponibilidad**. Si la
identidad se cae, se caen todos los sistemas que dependen de ella.

Esto es real y hay que decirlo. Mitigaciones:

- Sytadel **ya está en producción** con huella chica y costos acotados (~US$13–26/mes
  de infraestructura).
- El modelo contempla **mantenimiento continuo** como servicio (no queda
  "huérfano").
- El mismo riesgo de "si se cae la identidad, se cae todo" **existe igual con un
  proveedor externo** — con la diferencia de que ahí la Unión no controla la
  solución.

---

## Recomendación

**Adoptar Sytadel como la capa de identidad única de la Unión Uruguaya.**

A la escala de la Unión el costo es prácticamente equivalente a cualquier
alternativa, así que la decisión se juega en **control, propiedad y encaje**:
una sola identidad, propia, hecha a medida, que conecta todos los sistemas
actuales y futuros sin ataduras de precio por usuario ni pérdida de soberanía
sobre los datos de las personas de la Unión.
