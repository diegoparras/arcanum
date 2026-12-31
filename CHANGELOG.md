# Changelog

Formato basado en [Keep a Changelog](https://keepachangelog.com/es/1.0.0/).
Versionado semántico ([SemVer](https://semver.org/lang/es/)).

## [2.8.16] - 2026-12-31

### Seguridad
- `node-forge` pasa a 1.7.0 (certificados y firma de los pedidos a ARCA) y `fast-xml-parser` a 5.12.2
  (lectura de las respuestas): cierran los avisos publicados. La firma que se envía a ARCA es idéntica,
  byte a byte, a la de la versión anterior.
- La imagen usa Node 24.24.0, la versión de seguridad del 9/12.
- Herramientas de desarrollo (no van en la imagen): `js-yaml` 4.3.3 y `cross-spawn` 7.1.2.

### Corregido
- Alta de un CUIT: si la razón social tenía comillas curvas o guion largo, el pedido de certificado
  (CSR) salía ilegible y no servía para subirlo a ARCA. Ahora sale bien.

## [2.8.15] - 2026-12-22

### Documentación
- **Lista para hostings administrados** (PikaPods, Railway, Elestio, Coolify, Dokploy): `DESPLIEGUE.md`
  suma la "Opción C" con la configuración completa (imagen, puerto, volumen, base, chequeo de salud y
  variables obligatorias, recomendadas y opcionales), y por qué `ARCANUM_MASTER_KEY` no se genera en
  producción.
- **README en inglés** (`README.en.md`), para las plataformas y los usuarios de afuera, con el enlace
  desde el README.
- La imagen declara su licencia (MIT) en sus etiquetas: antes figuraba como "sin especificar".

## [2.8.14] - 2026-12-04

### Corregido
- Correo: si la clave (ARCANUM_SMTP_PASS) llega vacía al contenedor, el mensaje lo dice así, en
  lugar de "rechazó el usuario o la clave" (el servidor de correo ni siquiera la recibió).
- Las variables del correo se leen sin espacios ni comillas alrededor, como suelen quedar al
  pegarlas en el panel.

### Agregado
- Al arrancar, el registro muestra qué datos de correo recibió Arcanum (servidor, puerto y si hay
  usuario, clave y remitente), sin mostrar ningún valor secreto.

## [2.8.13] - 2026-12-04

### Corregido
- El mensaje de un error del servidor de correo trae también su respuesta textual (por ejemplo,
  "535 Invalid username or password"), para saber la causa exacta. Si la respuesta incluyera la
  clave, se tapa.

## [2.8.12] - 2026-12-04

### Corregido
- Si el servidor de correo rechaza un envío, el panel ya no muestra "Error interno": dice qué pasó
  y qué revisar (falta el usuario y la clave, usuario o clave rechazados, remitente de un dominio
  sin verificar o no se pudo conectar, con la sugerencia de probar el puerto 587).

## [2.8.11] - 2026-12-04

### Agregado
- Envío del comprobante por email al cliente: el PDF original adjunto, con el correo del servidor
  (`ARCANUM_SMTP_*`). Se pide al emitir (casilla en Emitir, `"enviarPorEmail": true` en la API y en
  los lotes) o después, con el botón Email de Comprobantes o `POST /api/comprobantes/{…}/email`. Si
  el email falla, la emisión no falla: el resultado dice que no salió y por qué. Cada envío queda
  registrado en el comprobante.
- Factura de Crédito Electrónica MiPyME (FCE) A, B y C, con sus notas de crédito y débito: CBU del
  emisor (con sus dígitos verificadores), alias, transferencia (SCA o ADC), vencimiento para el
  pago aunque sea de productos y, en las notas, si anulan una factura rechazada. Viajan a ARCA en
  `<Opcionales>`. Emitir recuerda el CBU, el alias y la transferencia de cada emisor.
- Recibos A, B y C.
- Comprobantes asociados según lo que ARCA admite para cada tipo, con los remitos (Remito R,
  cárnico, harinero, tabaco y los demás electrónicos). La Factura C no lleva asociados. En las
  notas de FCE cada asociado lleva su fecha y el CUIT del emisor se completa solo.
- Decimales de cantidad y precio unitario (de 2 a 6), como en RCEL. La pantalla no redondea a
  escondidas: si se carga más decimales que los elegidos, lo marca antes de emitir.
- PDF: tabla de "Otros tributos" con el detalle de cada uno, datos de la FCE (CBU, alias,
  transferencia y vencimiento) y nombres de recibos y FCE.
- Lotes: columnas `condicionesVenta`, `referenciaComercial` y `actividades` (varios valores
  separados por "|"); el email de cada ítem queda como email del receptor y el período ("AAAA-MM")
  da las fechas de servicio del mes. Opción de mandar el PDF por email al emitir.
- MCP: la vista previa acepta los datos de la FCE, los opcionales y los decimales; los catálogos
  traen tipos de comprobante, remitos, qué se puede asociar a cada tipo y las transferencias.
  Sigue siendo solo de lectura: no emite ni manda emails.

## [2.8.10] - 2026-12-04

### Agregado
- Emitir pide los mismos datos que "Comprobantes en línea" (RCEL) de ARCA:
  - Detalle por líneas: código, producto o servicio, cantidad, unidad de medida (la lista de RCEL),
    precio unitario, % de bonificación y, en A y B, alícuota por línea (también exento y no
    gravado). Los importes que van a ARCA salen de las líneas: en A el IVA se suma a precios sin
    IVA, en B se separa de precios finales y en C no se discrimina.
  - Otros tributos (percepciones, impuestos internos), con el importe calculado de base y alícuota.
  - Fecha del comprobante, período facturado y vencimiento para el pago en servicios, moneda
    extranjera con la cotización oficial de ARCA, actividades asociadas y referencia comercial.
  - Receptor con las 11 condiciones frente al IVA y, para cada una, solo los documentos que admite
    (como RCEL); email; condiciones de venta (se pueden marcar varias); comprobantes asociados.
  - Notas de débito A, B y C.
- API: `actividades` (viajan a ARCA en <Actividades>), `condicionesVenta`, `referenciaComercial` y
  `receptorEmail` al emitir; GET /api/wsfev1/catalogos (catálogos fijos de RCEL), GET
  /api/wsfev1/cotizacion y la tabla `actividades` en /api/wsfev1/parametros.
- La vista previa avisa si las líneas no suman lo facturado y marca un documento que no corresponde
  a la condición frente al IVA (por ejemplo, un Responsable Inscripto sin CUIT).
- MCP: vista_previa_comprobante acepta las líneas, los tributos y los datos nuevos; nueva herramienta
  de consulta catalogos_facturacion.
- PDF: referencia comercial y varias condiciones de venta (en los dos modelos).

### Corregido
- Emitir mandaba mal tres alícuotas: 5% salía como 27%, 27% como 0% y 0% como 2,5% (los ids de ARCA
  no son el porcentaje). La ayuda del MCP tenía el mismo error.
- Emitir revisa el formulario antes de mandarlo y, si algo está mal, lo muestra y no llama a ARCA:
  cantidades o precios negativos, bonificación fuera de 0-100%, números mal escritos, documento sin
  número, nota sin comprobante asociado (o sin su punto de venta) y moneda extranjera sin cotización.
- Los montos con punto de miles se leían mal: "1.500" era 1,5 y ahora es 1500 ("1,234.56" también).
- El IVA que terminaba justo en medio centavo redondeaba para abajo (38,535 daba 38,53).
- Con documento 99 el número va siempre en 0, también para clientes del exterior.
- La API rechaza (422) importes negativos antes de pedir el CAE.
- Lo emitido con CAEA guarda la condición de venta y la referencia comercial, igual que con CAE.
- La condición de venta escrita a mano ya no se corta en 120 caracteres.
- La vista previa marca como problema un documento sin número; que el documento no sea el habitual
  para la condición frente al IVA pasa a ser advertencia (salvo Factura A, que exige CUIT).

## [2.8.9] - 2026-12-04

### Agregado
- Facturador masivo: plantilla CSV para bajar desde "Nuevo lote" (o en GET /api/lotes/plantilla.csv),
  lista para completar en Excel, y botón "Cargar archivo" para subirla completada. Acepta el CSV
  "UTF-8" y el "delimitado" común de Excel sin romper los acentos.
- Lotes: columnas "descripcion" (sale como línea de detalle en el PDF; ARCA no la recibe) y
  "condicionIva" del receptor (RG 5616), por comprobante. La descripción se ve en el detalle del lote.

### Cambiado
- El CSV de un lote se lee como lo guarda Excel en castellano: separador ";", celdas entre comillas
  (con ";" o comillas adentro) e importes con coma decimal ("1.234,56"). Antes, "12,50" quedaba
  sin importe.

## [2.8.8] - 2026-12-01

### Agregado
- Emitir: campo "Descripción" para decir qué se vende o qué servicio se presta. Sale como línea de
  detalle en el PDF (en los dos modelos); ARCA no la recibe en WSFEv1. Vacío, el PDF sigue
  poniendo el concepto genérico ("Productos", "Servicios").

### Corregido
- Emitir: la Factura C y la Nota de Crédito C sumaban el IVA de la alícuota elegida (100 quedaba en
  121). Ahora no llevan IVA: la alícuota queda deshabilitada y el importe escrito es el total.

## [2.8.7] - 2026-12-01

### Corregido
- Deuda de un contribuyente (sud_restricciones) figuraba caído con "UNABLE_TO_VERIFY_LEAF_SIGNATURE": el
  servidor de producción de ARCA no manda el certificado intermedio de Sectigo, y Node no lo completa
  solo como un navegador. Arcanum lo trae y lo usa solo para conectarse con ARCA. No agrega
  confianza nueva: está firmado por una raíz que Node ya trae.

## [2.8.6] - 2026-12-01

### Cambiado
- Generador: todas las tarjetas (datos del pedido, explorador y bloques de código) tienen el mismo
  ancho y la misma separación entre sí.

## [2.8.5] - 2026-12-01

### Cambiado
- Generador: el explorador muestra las operaciones de a 5, con el rango ("6–10 de 23") y flechas
  para subir y bajar. Así los bloques de código quedan a la vista sin bajar tanto. La última tanda
  también trae 5, para que la pantalla no salte; al cambiar de servicio vuelve a la primera.

## [2.8.4] - 2026-12-01

### Cambiado
- Generador: el servicio del explorador y el del "Endpoint" van juntos. Al elegir un servicio en
  cualquiera de los dos (o un ejemplo armado, como "Último número autorizado"), el otro lo sigue,
  las operaciones se leen solas y la ruta, el cuerpo y el código (n8n, cURL, JavaScript y Python)
  se rehacen. "Ver operaciones" pasa a "Volver a leer".
- Generador: el cuerpo de un servicio de Aduana trae los datos que pide (tipoAgente, rol...) con su
  valor por defecto, aunque ARCA no entregue el contrato. Sin operación de prueba, el generador toma
  la primera operación del servicio en vez de dejar "OPERACION".
- Explorador: marca la operación de prueba y las que el pasaje genérico no arma, con el motivo (sin
  botón "Usar"). Un servicio dado de baja muestra el motivo y cuál lo reemplaza.

### Corregido
- Generador: al cambiar de servicio quedaba la lista de operaciones del anterior, y "Usar" cargaba
  una operación del servicio viejo. Si se cambia rápido, ahora gana siempre el último elegido.
- Generador: "Usar" dejaba el selector "Endpoint" en blanco.
- Generador: el cuerpo en Python quedaba con la sangría corrida.
- Operaciones de un servicio: una página de error o de mantenimiento de ARCA quedaba guardada para
  siempre como si fuera el contrato ("sin operaciones"). Ahora da un error claro y no se guarda; el
  contrato se guarda una hora y, si al releerlo ARCA falla, se usa la copia anterior.
- Operaciones de un servicio: ya no se listan como parámetros las credenciales propias de cada
  servicio (Aduana y otros), y no se esconde un parámetro real con nombre parecido (como el Cuit a
  consultar de Reproweb).

### Agregado
- `GET /api/services` devuelve `extras`: los datos de Aduana que pide el pedido genérico de cada
  servicio. `GET /api/services/{id}/operaciones` los devuelve también, marca `prueba` y
  `noSoportada`, y acepta `actualizar=1` para releer el contrato (como mucho cada 30 segundos).

## [2.8.3] - 2026-12-01

### Corregido
- Catálogo cotejado contra el contrato (WSDL) que publica ARCA para cada servicio. Donde el manual
  y el contrato no coincidían, ahora manda el contrato, que es lo que valida el servidor de ARCA:
  - Carta de Porte (WSCPE): apuntaba a un servidor que no es el de ARCA y usaba otro formato. Ahora
    va a cpea-ws.afip.gob.ar con su formato real (pedidos ConsultarUltNroOrdenReq y similares, con
    `<auth>`) y su operación de prueba.
  - Reproweb (AGR): ruta de producción, operación de prueba `dummy` y bloque de credenciales `Auth`.
  - Presentación de DDJJ, tiendas libres, deuda de un contribuyente y otros diez servicios: el
    namespace tenía otra mayúscula u otro dominio que el del contrato, y ARCA rechazaba el pedido.
  - Tablas de referencia MARIA y Grandes Operadores: bloque de credenciales con el nombre y el
    orden del contrato.
  - Deuda de un contribuyente (sud_restricciones): ahora tiene operación de prueba.
- Estado de ARCA: cuando no se puede conectar, el motivo dice la causa real (por ejemplo,
  "fetch failed (ECONNRESET)") y no solo "fetch failed".

### Cambiado
- Seguimiento vehicular (WSSV) figura en producción como "no se puede chequear", con el motivo:
  el servidor de producción de ARCA corta la conexión a quien no es prestador habilitado. En
  homologación se chequea como siempre.

## [2.8.2] - 2026-11-30

### Cambiado
- Estado de ARCA (panel): muestra los 48 servicios del catálogo, no solo los que tienen operación
  de prueba. El resto se chequea pidiendo su contrato (WSDL, sin credenciales) cada 30 minutos: confirma
  que el servicio responde, no que los datos del catálogo estén bien. Cada fila dice cómo se chequea;
  los dados de baja figuran como tales. Los caídos van primero y la tabla tiene paginación.

### Agregado
- Cuando un servicio cae, el panel muestra el motivo (lo que contestó ARCA) y el registro del
  servidor deja una línea al caer y otra al volver, sin repetirla en cada chequeo.

## [2.8.1] - 2026-11-30

### Cambiado
- Servicios: cada categoría se pliega tocando su título, con la cantidad de servicios al lado,
  y "Plegar todo" / "Desplegar todo". Cuáles quedan plegadas se recuerda en el navegador.
- Servicios: los botones Verificar, Cómo activar y Editar quedan siempre en una fila, arriba a la
  derecha de cada tarjeta, a la misma altura en todas (antes se partían en dos renglones según el
  largo del texto). En el celular pasan abajo del texto.

## [2.8.0] - 2026-11-30

### Agregado
- **23 servicios nuevos en el catálogo: ahora son 48**, todos los del catálogo oficial de ARCA que
  tienen manual público. Cada uno sale de su manual (dirección, servicio WSAA, namespace y formato
  de credenciales) y cita el enlace a ese manual en "Cómo activar":
  - Consultas: padrón A100 (tablas de parámetros), Reproweb (AGR), Economía del Conocimiento
    (WSCEC), impuesto al cheque (WSICDB), percepción de IVA a plataformas (WSRGIVA) y deuda de un
    contribuyente (sud_restricciones).
  - Facturación: seguros de caución (WSSEG).
  - Declaraciones y retenciones: estado de una DDJJ presentada y certificado de retención de IVA
    C2005 (SIRE).
  - Trabajo: F931 y Mi Argentina.
  - Agro y otros: caña de azúcar (WSLCA), régimen tabacalero (WSTABACO), certificados CETA de la
    DNRPA (WSCTA) y juegos de azar (JAZA).
  - Aduana: PEMA, tablas MARIA, consulta de depositario fiel, tiendas libres, Coraza Electrónica
    de Seguridad, Grandes Operadores, wEnysa y seguimiento vehicular.
- **El motor genérico arma las credenciales de cada servicio según el catálogo** (bloque, campos y
  orden), en lugar de suponer el formato de factura electrónica. Los de Aduana llevan tipo de
  agente y rol: se mandan en el cuerpo de `POST /api/ws` y, si el manual fija uno solo, van por
  defecto. wEnysa lleva además aduana y lugar operativo.
- La pantalla de Servicios avisa "uso restringido" (bancos, organismos, agentes de Aduana), "dado
  de baja" y lo que el manual de ARCA no deja claro y conviene confirmar.

### Cambiado
- **WSCTG figura dado de baja**: lo reemplazó la Carta de Porte Electrónica (RG Conjunta
  5017/2021). Llamarlo responde 410 con el reemplazo.
- WSLTV se llama Liquidación de Tabaco Verde y manda `<auth>` con `<cuit>`, como dice su manual.
- Los tres servicios de Aduana que ya estaban (depositario fiel, INV y terminales) mandan las
  credenciales como piden sus manuales: bloque de autenticación con CUIT, tipo de agente, rol,
  token y firma (antes iban como en factura electrónica). También se corrigió el nombre del
  servicio WSAA de WGesINV y wDepMovimientos, y el namespace de dos de ellos.

### Corregido
- Editar un servicio desde el panel ya no borra lo que el formulario no muestra (formato de
  credenciales, acción SOAP, operación de prueba) ni vuelve a habilitar uno deshabilitado.
- Guardar el catálogo valida el formato de credenciales, las operaciones no soportadas y la baja:
  un dato mal formado responde 400 y no llega a armarse en el XML.

### Sin cambios a propósito
- La presentación de DDJJ con archivo (operación `upload`) no se arma por el pasaje genérico: viaja
  como adjunto MTOM. Responde 501 con el motivo; la consulta del estado sí funciona.
- Quedan afuera sud_contrataciones (su manual publicado es el de otro servicio), la revocación del
  A.P.E. (sin documentación) y SETIWS-PAGO-API (otra autenticación, solo organismos con convenio).

## [2.7.0] - 2026-11-30

### Agregado
- **Seis herramientas nuevas en el servidor MCP**, todas de solo consulta (ahora son 25):
  - `mis_retenciones`: las retenciones y percepciones de un período, con el total, lo retenido y
    lo percibido, los totales por impuesto y por agente (con su nombre) y si el período está
    bajado entero. Filtra por impuesto, tipo y agente; con `detalle` trae hasta 50 movimientos.
  - `posicion_iva`: estimación del IVA del mes de un responsable inscripto. Débito fiscal menos
    crédito fiscal (de Mis Comprobantes) menos las retenciones y percepciones de IVA (códigos 30,
    216 y 767 de Mis Retenciones), con lo que quedaría a pagar o de libre disponibilidad. Avisa lo
    que falta bajar y si el CUIT emite solo clase C. No suma saldos de meses anteriores: no
    reemplaza la declaración jurada.
  - `analisis_comprobantes`: lo que muestra la vista Análisis del panel (facturado y comprado
    contra el período anterior, IVA débito y crédito, mes a mes, los 5 principales clientes y
    proveedores y totales por tipo).
  - `estado_caea`: si el CAEA está prendido, si ya está el de esta quincena y el de la próxima, y
    por cada CAEA lo que falta informar y los días hasta la fecha tope, con una alerta (ok,
    pendiente, urgente o tope_vencido). Lee lo guardado: no consulta a ARCA.
  - `facturador_pendientes`: lo pendiente del facturador masivo, con el semáforo de atraso, el
    más atrasado primero.
  - `chequeo_cliente`: en una sola respuesta, el certificado, la clave fiscal, la última bajada de
    Mis Comprobantes y de Mis Retenciones, los datos que faltan para el PDF, las comunicaciones
    sin leer de la e-Ventanilla (sin abrirlas), el CAEA y la cola de emisión, con las alertas
    ordenadas de la más grave a la menos grave. Si una parte no se puede revisar, sigue con el
    resto.
- Emitir sigue fuera del MCP: se hace por la API REST con una clave de rol `operador`.


### Agregado
- **Mis Retenciones muestra el nombre de cada agente.** La API de ARCA trae solo el CUIT: Arcanum
  busca el nombre en el padrón (A5), una vez por agente, con el certificado del CUIT titular o, si
  no tiene, con el de otro CUIT con certificado vigente. Queda guardado aparte de las filas (tabla
  `mr_agentes`), así que volver a bajar un período no lo borra. Si el padrón no responde, el
  listado sale igual y se reintenta una hora después.

## [2.6.0] - 2026-11-30

### Agregado
- **Mis Retenciones en el panel**, con sección propia en la barra lateral (ARCA → Mis Retenciones):
  - período rápido (este mes, mes anterior, últimos 3 meses, este año, año anterior) o fechas a mano;
  - qué parte del período está bajada de ARCA, con "Bajar de ARCA" si falta algo y "Ver en vivo"
    si se está bajando;
  - totales del período, de retenciones y de percepciones, y cantidad de agentes;
  - resumen por impuesto (con su porcentaje) y por agente;
  - el detalle ordenable por cualquier columna, con el paginador de la suite.
  Un clic en un total, un impuesto o un agente filtra todo, y los filtros se ven como etiquetas
  que se quitan de a una.
- `GET /api/mis-retenciones/{cuit}/export.csv`: el CSV del período con los mismos filtros (tipo,
  impuesto y agente, CUIT o certificado), sin fórmulas.
- En Sincronizaciones, las corridas de Mis Retenciones que terminaron bien tienen "Ver retenciones".

### Cambiado
- En Sincronizaciones, "Qué" se ve en castellano (Emitidos y recibidos, Mis Retenciones).
- Con "Mis Retenciones" elegido en Sincronizar, la ayuda del rango habla de Mis Retenciones (antes
  quedaba el texto de emitidos y recibidos).
- **La receta de Mis Retenciones, rehecha sobre la página real de ARCA.** En vez de llenar el
  formulario y exportar (ARCA solo exporta a Excel .xls y en diferido), le pide los datos a la misma
  API que usa la página: tres pedidos por tramo (impositivas, seguridad social y aduaneras) traen
  todos los impuestos juntos, en un solo ingreso. Un impuesto sin datos ya no corta la corrida.
- El parser de Mis Retenciones lee la respuesta de esa API: importes negativos de las anulaciones,
  nombre del impuesto a partir del código, tipo de comprobante; y si ARCA tiene más filas de las que
  devolvió (tope 2000 por pedido), la corrida falla en vez de guardar el período a medias.
- La corrida de Mis Retenciones pasa también las fechas en AAAA-MM-DD (`desde_iso`, `hasta_iso`).

## [2.5.0] - 2026-11-30

### Agregado
- **Mis Retenciones.** Arcanum baja de ARCA las retenciones y percepciones que los agentes
  informaron para un CUIT, con la misma clave fiscal de Mis Comprobantes y como una corrida más
  (tipo `retenciones`): se mira en vivo, se cancela y guarda la pantalla si falla, igual que las de
  Mis Comprobantes. Es lo que usa la conciliación fiscal de Fulgoria.
  - `GET /api/mis-retenciones/{cuit}?desde=&hasta=`: lo bajado del período y qué parte está cubierta.
  - `POST /api/mis-retenciones/{cuit}/sincronizar`: baja el período (sin rango, el mes en curso y
    los dos anteriores).
  - Receta propia, editable y restaurable desde Fisherboy y Mis Comprobantes (superadmin).
  - En el panel, "Mis Retenciones" en la lista de qué sincronizar.
  - Webhooks `mis_retenciones_sincronizado` y `mis_retenciones_fallo`.
  - El archivo de ARCA se lee por los encabezados (CSV en Latin-1 o UTF-8, también dentro de un ZIP,
    o JSON) y se guarda sin duplicados.
  - Un período sin retenciones termina bien solo si ARCA lo dice en la página. Si no se pudo
    exportar, la corrida falla: nunca se da por vacío un período que no se leyó.

### A verificar
- Los pasos de la receta dentro de Mis Retenciones (el formulario de fechas, Consultar y Exportar)
  no se probaron todavía contra ARCA. El login y la apertura del servicio son los de Mis
  Comprobantes. Conviene mirar en vivo la primera corrida y ajustar el paso que falle desde el
  panel. La IA de Fisherboy para estos pasos se habilita con `ARCANUM_MR_IA=1` (apagada por
  defecto, igual que en Mis Comprobantes).

## [2.4.2] - 2026-11-27

### Agregado
- **Paginación en todas las tablas del panel:** Clientes, Comprobantes, Contingencia, Facturador
  (lotes y el detalle de cada lote), Facturas recibidas, Sincronizaciones de Mis Comprobantes,
  Webhooks, Usuarios y Claves de API. Las mismas opciones que en Mis Comprobantes: 10, 25, 50, Todas
  o Personalizado, y cada tabla recuerda la suya.
- Facturas recibidas pide cada página a Factorum, así recorre todas y no solo las primeras 200.

### Cambiado
- Comprobantes trae hasta 5000 (antes 200) y la cola de contingencia hasta 1000, para que las
  páginas abarquen todo.
- Los botones de las tablas ya no se parten en dos líneas.

## [2.4.1] - 2026-11-27

### Agregado
- **Paginación en la tabla de Mis Comprobantes** (y en el listado de Análisis, que es la misma):
  filas por página 10, 25, 50, Todas o Personalizado (un número de 1 a 1000), con el rango visible y
  la navegación por páginas. La elección se recuerda en el navegador; al filtrar u ordenar vuelve a
  la primera página. El orden sigue aplicando sobre todo lo filtrado, no sobre la página.
- El paginador es un componente del sistema de diseño de la suite (`.paginador` en
  `escriba-ui.css`): toda tabla nueva lo lleva.

### Cambiado
- La tabla trae hasta 5000 comprobantes con los filtros (antes 500), para que "Todas" y el orden
  abarquen el período completo.
- Fecha, número de comprobante e importe ya no se cortan en dos líneas.

## [2.4.0] - 2026-11-27

### Agregado
- **Emitidos para el libro de ventas de Factorum.** `GET /api/mis-comprobantes/{cuit}/emitidos?desde=&hasta=`
  devuelve los comprobantes emitidos del período (por fecha de emisión, hasta 20.000 y hasta 2 años),
  con el receptor (tipo y número de documento y denominación) y los importes, y qué parte del período
  está bajada. Factorum lo usa para armar el **Libro IVA Digital de ventas**.
- La **cobertura** sale de las sincronizaciones de **emitidos** (o de ambos) que terminaron bien. Una
  sincronización de recibidos no cuenta para los emitidos.
- **Detalle por alícuota.** Mis Comprobantes trae el neto y el IVA de cada alícuota: ahora se guardan
  al sincronizar, junto con los otros tributos, y solo si cierran con los totales del comprobante (si
  no cierran, el comprobante queda sin detalle, nunca con uno equivocado). Para lo bajado antes de
  esta versión, volvé a sincronizar los emitidos del período.
- Si Mis Comprobantes no trae el detalle, se usa el de la **emisión propia de Arcanum** (lo que se mandó
  por WSFEv1 y ARCA aprobó), cuando es el mismo comprobante y el total coincide. La emisión propia
  aporta además las percepciones y los impuestos internos por separado. La respuesta dice de dónde
  salió el detalle y avisa si las dos fuentes no coinciden.
- Igual que los recibidos: alcanza con una clave de rol **lectura**, respeta los CUITs permitidos de
  la clave (otro CUIT responde 403), cada pedido queda en la auditoría como
  `mis-comprobantes:emitidos` y un error inesperado responde un mensaje genérico.

### Cambiado
- Lo que se emite por WSFEv1 guarda también el detalle de los tributos (antes, solo su total).
- Mis Comprobantes en CSV con las columnas por alícuota: el neto gravado que se guarda es el total
  («Imp. Neto Gravado Total») y no el de la primera alícuota.

## [2.3.2] - 2026-11-27

### Cambiado
- **La sincronización diaria de Mis Comprobantes reparte los CUIT en una franja.** Antes entraban todos
  a ARCA juntos a la hora fija. Ahora cada CUIT tiene su propio minuto entre `ARCANUM_MC_HORA` (6 h por
  defecto) y esa hora más `ARCANUM_MC_VENTANA` (120 minutos), y ese minuto cambia todos los días: el
  acceso se parece más al de una persona y no se concentra. Sigue de a un CUIT por vez.
  `ARCANUM_MC_VENTANA=0` vuelve al comportamiento anterior. El panel muestra la franja y el horario
  de hoy de cada CUIT.
- Los avisos de topes de Monotributo corren una vez por día, al cerrar la franja.

### Corregido
- La guía de instalación decía que `ARCANUM_MC_HORA` venía apagada; el valor por defecto es 6.

## [2.3.1] - 2026-11-27

### Agregado
- **Listado de los comprobantes descargados, para integraciones.** `GET /api/mis-comprobantes/{cuit}/descargados`
  y la herramienta MCP `listar_comprobantes_descargados` devuelven lo ya bajado de Mis Comprobantes, uno por uno:
  id estable, emitido o recibido, tipo y su nombre, punto de venta, número, fecha, contraparte, importes en número,
  moneda, cotización y CAE. Filtros por tipo, fechas, contraparte y tipo de comprobante; paginación por cursor (50
  por pedido en MCP, hasta 200 por REST). Si no hay nada para el periodo, lo dice. Solo lectura: no entra a ARCA.

## [2.3.0] - 2026-11-27

### Agregado
- **Recibidos para conciliar con Factorum.** `GET /api/mis-comprobantes/{cuit}/recibidos?desde=&hasta=`
  devuelve en una sola respuesta los comprobantes recibidos de ese período (por fecha de emisión,
  hasta 20.000 y hasta 2 años) y qué parte del período está bajada de Mis Comprobantes. Factorum
  lo usa para su pantalla **Conciliación**: cruza lo que cargó el estudio con lo que ARCA dice que
  el cliente recibió.
- La **cobertura** sale de las sincronizaciones que terminaron bien (de recibidos o de ambos): los
  rangos bajados, los días del período que faltan, la última sincronización que terminó bien, la
  última corrida (con su error, si falló) y la que está en curso. Una corrida que falló a mitad no
  cuenta como cubierta, aunque haya guardado algunos tramos.
- Alcanza con una clave de rol **lectura** (es un `GET`) y respeta los CUITs permitidos de la clave:
  otro CUIT responde 403. Cada pedido queda en la auditoría como `mis-comprobantes:recibidos`.

## [2.2.1] - 2026-11-27

### Corregido
- **Si entrás por Lockatus, ya no hace falta una ficha local con tu email para abrir Factorum.**
  Arcanum toma el email verificado que manda Lockatus al iniciar sesión y lo usa en la grilla de
  la suite. Antes, con un usuario de Lockatus que no es un email (por ejemplo `diegoparras`),
  abrir Factorum respondía «Tu usuario de Arcanum no tiene email» salvo que un superadmin creara
  una ficha con ese usuario y el email.
- Si tenías una sesión de Lockatus abierta de antes de actualizar, cerrá sesión y volvé a entrar
  para que Arcanum tome tu email.

### Cambiado
- El email que va a Factorum se elige así: el de tu ficha en **Usuarios** si existe y lo tiene;
  si no, el email verificado de Lockatus; si no, tu usuario si es un email. Si no hay ninguno, el
  aviso de siempre.
- Si Lockatus indica que el email **no está verificado** (`email_verified: false`), Arcanum no lo
  usa para nada: ni para abrir Factorum ni como nombre de usuario (en ese caso el usuario es el
  identificador de Lockatus, `sub`).
- El menú de usuario muestra tu email, y `GET /api/auth/me` lo devuelve en `usuario.email` (o
  `null`).
- Quien llega desde Factorum se sigue reconociendo por email, también con el login solo por
  Lockatus: una ficha local con tu usuario de Lockatus pero sin email no se mezcla con la que se
  crea por el pase. Si querés que sean la misma, cargale el email a la ficha.

## [2.2.0] - 2026-11-27

### Agregado
- **Suite Escriba: pase entre Arcanum y Factorum.** Con las dos apps conectadas se pasa de una a
  la otra sin volver a loguearse. Contrato en `docs/suite-pase.md`.
- **Grilla de la suite** arriba a la derecha (solo si hay alguna app conectada): tocando
  **Factorum**, Arcanum le pide un pase con su token de Factorum y entrás directo. La puede usar
  cualquier sesión del panel, también la de rol lectura (en Arcanum no modifica nada). Por API:
  `GET /api/suite/apps` y `POST /api/suite/abrir/factorum`.
- **Entrar desde Factorum**: `POST /api/suite/pase` con una clave de Arcanum que tenga **Puede
  abrir sesiones de la suite**, y `GET /suite/entrar?pase=...` abre la sesión. Quien ya tiene
  usuario entra con su rol y sus CUITs de Arcanum; quien no, se da de alta con origen `factorum`
  (se puede apagar). El rol queda topeado por la clave y los CUITs se intersecan con los de ella.
  El pase sirve una vez y vence a los 60 s; en la base queda solo su SHA-256.
- **Claves de API**: **Puede abrir sesiones de la suite** y **rol tope** (operador por defecto;
  admin y superadmin solo los pone un superadmin). Se cambia con el botón **Suite** de cada clave
  (`PATCH /api/claves/:id/suite`) y pasa a la clave nueva al rotar.
- **URL pública de Arcanum**: `ARCANUM_PUBLIC_URL` o el menú **Suite Escriba (pase entre apps)**
  (superadmin), que también muestra los últimos pases emitidos, usados y rechazados.
- **Usuarios con email, origen y activo.** El email identifica a la persona en la suite. Un
  superadmin edita email, nombre y rol, y desactiva usuarios (`PATCH /api/usuarios/:usuario`).

### Seguridad
- **El pase sigue las reglas de sesiones de 2.1.14 y 2.1.17:**
  - `GET /suite/entrar` abre la misma sesión registrada y revocable que el login (origen `suite`),
    con la cookie `Secure` por la misma regla (https del proxy, producción o
    `ARCANUM_COOKIE_SECURE=1`). **Salir** la cierra en el servidor.
  - En cada pedido se relee el usuario: desactivarlo, borrarlo o bajarle el rol se nota al
    instante; vale lo más restrictivo entre lo que dio el pase y lo que tiene hoy en Arcanum.
  - Desactivar a alguien cierra todas sus sesiones abiertas, también las de un pase. Un
    desactivado no entra ni con contraseña ni con un pase.
- **CSRF:** `POST /api/suite/abrir/<app>` pasa por el mismo control que el resto del panel.
  `POST /api/suite/pase` solo acepta una clave habilitada para la suite (ni la cookie de sesión ni
  la clave maestra).
- **Alta estricta, como en 2.1.16:**
  - Los CUITs que manda la otra app se validan como en cualquier alta: uno mal formado es un
    `400`, nunca se descarta en silencio.
  - Admin y superadmin no quedan con una lista de CUITs: con una, la persona entra como operador.
  - `suite` y `suiteRolTope` de una clave, y `email` y `nombre` de un usuario, que no se entienden
    son un `400`. El email no acepta comillas, `<` `>` ni separadores.
  - A un usuario con CUITs no se le puede dar rol admin o superadmin desde Editar.
- **Política de cuentas:** el usuario creado por un pase no tiene contraseña y no entra por el
  login normal (que responde igual que con un usuario inexistente). Quien tiene pendiente cambiar
  la contraseña inicial no puede usar un pase.
- El token de Factorum viaja solo al destino para el que se cargó (2.1.13), también en el pedido
  de pase y en el healthz.
- El token del pase no va a ningún registro ni a la auditoría, y la página que lo recibe responde
  sin caché y con `Referrer-Policy: no-referrer`. Los pases anónimos inválidos no dejan fila en la
  auditoría de la suite, que se borra con la misma retención que la de pedidos.
- El rol lectura suma una sola excepción de `POST`: `POST /api/suite/abrir/<app>`, desde una sesión
  del navegador.

## [2.1.22] - 2026-11-26

### Documentación
- El video del README muestra el logo como portada antes de reproducirse.
- `docs/fuentes/video/web.py` arma la versión web del video (720p, menos de 10 MB).

## [2.1.21] - 2026-11-26

### Documentación
- El video de presentación se reproduce directamente en el README, con sonido, sin descargarlo.

## [2.1.20] - 2026-11-26

### Documentación
- **README nuevo:** qué es Arcanum, qué problema resuelve y cómo instalarlo en minutos, con
  portada, galería de pantallas y la referencia técnica completa en secciones desplegables.
- **Video de presentación** (`docs/media/arcanum.mp4`) con música original, y un adelanto animado
  en el README.
- **Dos guías en PDF:** instalación (del servidor vacío al primer CAE, con EasyPanel, homologación,
  producción y solución de problemas) y uso (cada pantalla y cada integración).
- **Todo se regenera con scripts** (`docs/fuentes/`): una demo con datos ficticios y sin salida a
  internet, las capturas, la portada, las guías y el video. Nada se edita a mano.
- `CONTRIBUTING.md` con la convención de commits y de versiones; plantillas de issues y de pull
  requests.
- Ortografía al día en la documentación, los comentarios de configuración, el catálogo de
  servicios y la referencia de la API.

### Cambiado
- **Textos del panel y de la API con tildes:** unos 300 mensajes visibles que estaban sin acentos.
- **Importes con el mismo formato en todo el panel** (`$ 180.000,00`): Facturador, Comprobantes,
  Contingencia y Verificar factura mostraban `$180000.00`.
- **Comprobantes:** número con punto de venta y relleno (`0004-00001258`) y el nombre del tipo
  (Factura A, NC A) en vez del código.
- **Servicios y Generador:** las categorías se muestran con su nombre (Facturación, Agro y remitos)
  en vez de la clave interna.
- Los botones de acción de las tablas (Clientes, Facturador, Contingencia, Webhooks, Claves de API)
  quedan espaciados y en una sola línea; fechas, importes y etiquetas de estado ya no se cortan.
- Los títulos de sección respetan las mayúsculas del español ("Nuevo usuario", no "Nuevo Usuario").

### Corregido
- `openapi.yaml`: la descripción del parámetro `q` de Factorum tenía una coma sin comillas que
  creaba una clave falsa en el esquema.

### Interno
- Se quitó código sin uso (`renovarTokens`, `importarClave`) y se ordenaron comentarios.

## [2.1.19] - 2026-11-26

### Seguridad
- **El CI no publica nada sin pasar tests, lint y `npm audit`.** Antes cada push a `main`
  publicaba la imagen `:latest` sin correr nada. Ahora un job previo corre `npm ci`, el lint, los
  tests y `npm audit` de las dependencias de la app, y el build solo arranca si pasan.
- Las acciones de GitHub van fijadas por SHA (con la versión al lado), y el token del runner
  solo tiene permiso de escritura en el job que publica.
- **Imagen:**
  - Las dependencias se instalan con `npm ci` (exige el lock).
  - La imagen final no trae npm ni corepack, que la app no usa y tenían avisos de seguridad
    propios.
  - El código en `/app` queda de root: el usuario que ejecuta Arcanum no puede modificarlo.
  - Solo `/data` es escribible.

## [2.1.18] - 2026-11-26

### Agregado
- **Cancelar una sincronización de Mis Comprobantes** en curso, desde la lista de
  sincronizaciones. Cierra la sesión del navegador en ARCA; lo ya bajado queda guardado.

### Seguridad
- **Mis Comprobantes:**
  - Una sincronización abarca como máximo 3 años (`ARCANUM_MC_MAX_DIAS`). Cada año es un login
    con la clave fiscal; desde 1990 eran 74 logins seguidos.
  - Si el navegador de Fisherboy queda fuera de los dominios de ARCA (por ejemplo, tras una
    redirección), se corta la sesión.
  - Consultar una corrida ya no devuelve el token de la sesión de Fisherboy ni el log crudo.
  - El análisis acepta hasta 2 años por vez y frena con un aviso si hay demasiados comprobantes.
- **Tickets de WSAA cifrados en la base:** un volcado de Postgres ya no entrega tickets vigentes.
  Los guardados en claro antes de esta versión se siguen leyendo hasta que vencen.
- **Backups:** sin `ARCANUM_MASTER_KEY` o `ARCANUM_BACKUP_KEY` por entorno ya no se crean, porque
  la clave quedaría en el mismo volumen que los backups. En producción, Arcanum ya no genera una
  master key nueva en el volumen; una generada por una instalación previa se sigue usando.
- **Webhooks:** la protección contra destinos internos ahora valida la IP real a la que se
  conecta (también si el nombre resuelve a una IP interna), rechaza nombres sin dominio (servicios
  de la red interna) e IPv6 mapeadas, y no sigue redirecciones.
- **CSV exportados:** las celdas de texto que empiezan con `=`, `+`, `-` o `@` ya no se ejecutan
  como fórmula al abrirlas en la planilla. Los números, también los negativos, no cambian.
- **Lotes:** el email tiene que ser una sola dirección válida; nombre y período van en una línea;
  "Solicitar" se puede mandar una vez por día por item.
- **Factorum:**
  - Subir un lote o verificar responde enseguida si Factorum no está configurado, sin leer
    antes un cuerpo de hasta 80 MB.
  - Corregir un comprobante rechaza variantes de `cliente_cuit` con otra capitalización.
  - El panel fuerza a número el punto de venta y el número que devuelve.
- e-Ventanilla valida las fechas antes de armar el pedido a ARCA, y el ZIP de Mis Comprobantes se
  descomprime con tope.

## [2.1.17] - 2026-11-26

### Agregado
- **Cambiar contraseña** desde el menú (usuarios locales; los de Lockatus la cambian en Lockatus).
  Pide la actual y cierra las demás sesiones abiertas de ese usuario.
- **Borrar usuarios** desde Usuarios (superadmin). No se puede borrar el propio ni el último
  superadmin, y las sesiones del usuario borrado se cierran al instante.
- **La contraseña que Arcanum genera al instalarse se cambia en el primer ingreso:** hasta
  hacerlo no se puede usar nada más, y al cambiarla se borra el archivo donde había quedado.

### Seguridad
- Contraseñas de al menos 12 caracteres y distintas del usuario.
- Los errores internos (500) ya no muestran el mensaje técnico: dicen "Error interno" con un
  código para buscarlo en el log. Una cookie mal codificada de otra app del mismo dominio ya no
  deja el panel en 500, y un login con cuerpo vacío da 400.
- La cookie de sesión es `Secure` cuando el pedido llega por https, aunque ARCA esté en
  homologación (antes dependía solo del entorno de ARCA).
- `/api/health` responde solo `{ "ok": true }`, sin versión ni entorno. `/api/metrics`, para una
  clave o un usuario limitado a algunos CUITs, muestra solo los números de esos CUITs.
- El motor genérico (`/api/ws/...`) acepta otro `entorno` que el del sistema solo de un admin.
- Leer una comunicación de e-Ventanilla (o sus adjuntos) la marca como leída en ARCA: ahora pide
  rol operador o más. Listarlas sigue abierto al rol lectura.
- Los intentos de login y los logout quedan en la auditoría con IP y usuario.
- Una ruta que quedaba colgada sin responder ahora da 404, y el servidor tiene timeouts y tope de
  conexiones propios (`ARCANUM_REQUEST_TIMEOUT_MS`, `ARCANUM_MAX_CONEXIONES`).
- `.gitignore` ignora `data/` entera.

## [2.1.16] - 2026-11-26

### Seguridad
- **Importar un comprobante exige que ARCA lo constate.** Antes, si la constatación no se podía
  hacer (ARCA caído, certificado sin WSCDC), se importaba igual y quedaba como "Autorizado".
  Ahora no se guarda y la respuesta (503) dice por qué.
  - Un importado no genera PDF: es de un tercero y saldría con tu CUIT como emisor. En
    Comprobantes aparece marcado como **Importado**.
  - Si un importado ocupa el mismo punto de venta y número que una emisión propia, la emisión lo
    reemplaza. Antes la emisión no se registraba aunque ARCA hubiera dado el CAE.
- **Alta de claves y usuarios sin valores por defecto silenciosos.** Un CUIT mal tipeado (por
  ejemplo, con un dígito de menos) dejaba la credencial con acceso a todos los CUITs; un rol
  desconocido creaba un operador. Ahora los dos son un error 400 que dice qué está mal. Una clave o
  un usuario admin no aceptan lista de CUITs, porque el rol admin ve todos.
- **`docker-compose.yml` oficial:**
  - Pasa al contenedor todas las variables de `.env.example`; antes `ARCANUM_SESSION_SECRET`,
    OIDC, SMTP y el resto no llegaban.
  - Publica Arcanum solo en `127.0.0.1` (`ARCANUM_BIND` lo cambia).
  - Exige `POSTGRES_PASSWORD`. Si actualizás una instalación con la clave por defecto, poné
    `POSTGRES_PASSWORD=arcanum`.
  - El despliegue en EasyPanel por servicios no cambia.

## [2.1.15] - 2026-11-26

### Seguridad y disponibilidad
- **`/metrics` ya no puede tirar el proceso.** Escribía las cabeceras antes de consultar la base:
  un error de la base terminaba el proceso. Ahora calcula primero y, si falla, responde 503.
  Ningún error con la respuesta ya empezada tira el gateway, y una promesa rechazada sin manejar se
  registra en lugar de terminarlo. Las métricas se cachean 5 s y, con `ARCANUM_METRICS_TOKEN`,
  piden ese token.
- **El login a WSAA ya no retiene una conexión de la base mientras espera a ARCA.** Con ARCA lento,
  10 pedidos dejaban a toda la aplicación sin base. Ahora los pedidos simultáneos del mismo ticket
  comparten un solo login, sin transacción abierta. El diagnóstico `GET /api/wsaa/:cuit/:servicio`
  pide rol operador y un servicio del catálogo.
- **Login más difícil de atacar:**
  - Tarda lo mismo exista o no el usuario: ya no sirve para averiguar qué usuarios hay.
  - La verificación de la contraseña ya no frena al resto de los pedidos.
  - La IP para el límite es la que agrega el proxy (`ARCANUM_PROXIES`, 1 por defecto); cambiar
    la cabecera `X-Forwarded-For` ya no resetea el límite.
  - Además del límite por IP hay uno por usuario (10 fallos, 15 min) y uno global.
  - Usuario de hasta 64 caracteres y cuerpo de hasta 8 KB: el registro de intentos tiene tope
    de memoria y no guarda el usuario en claro.
- **MCP:** un lote JSON-RPC acepta hasta 10 mensajes y los atiende de a uno. Cada herramienta
  descuenta del límite de la clave, deja su fila de auditoría y pasa por el detector de uso
  anómalo con su propio CUIT. Antes un lote de N contaba como un solo pedido.
- **Auditoría de pedidos acotada:**
  - Los pedidos anónimos rechazados ya no dejan fila (los intentos de login sí).
  - La ruta se trunca y el CUIT se guarda solo si son 11 dígitos.
  - Las filas se borran a los 90 días (`ARCANUM_AUDITORIA_DIAS`).
- Los backups ya no incluyen la tabla de sesiones.

## [2.1.14] - 2026-11-26

### Seguridad
- **Cerrar sesión cierra la sesión de verdad.** Antes la cookie no tenía estado: el logout solo la
  borraba del navegador y una copia seguía valiendo 12 horas. Ahora cada sesión queda registrada
  en el servidor (tabla `sesiones`) y el logout la revoca. Para los usuarios locales, el rol y los
  CUITs se releen de la base: si le cambiás el rol a alguien o lo borrás, aplica en segundos.
  **Al actualizar, todos tienen que volver a entrar una vez.** Las claves de API no cambian.
- **CSRF:** con sesión del panel, un pedido que escribe tiene que venir del propio Arcanum
  (`Sec-Fetch-Site` u `Origin`) y, si trae cuerpo, declararlo JSON. Un POST `text/plain` desde
  una app hermana del mismo dominio ya no pasa. Las integraciones con clave de API no se ven
  afectadas.
- **Cabeceras de seguridad en todas las respuestas:** `X-Content-Type-Options`, `X-Frame-Options`
  (el panel no se puede enmarcar), `Referrer-Policy`, `Permissions-Policy` y HSTS detrás de https.
  El panel sale con una CSP que impide cargar scripts de otro origen y mandar datos a otro host.
- **Catálogo:** el enlace de documentación de un servicio solo acepta `https://`.
- **Webhooks:** la URL se guarda normalizada (`<`, `>` y comillas quedan codificados).

### Corregido
- **`/docs` estaba en blanco.** Cargaba Redoc "latest" desde su CDN, que pasó a la versión 3 (un
  módulo ES que no corre así). Ahora usa una versión fija (2.5.0) con verificación de integridad
  (SRI): el CDN no puede cambiar el script que corre en este origen.
- La versión que muestra la documentación de la API estaba congelada en 0.10.6.

## [2.1.13] - 2026-11-26

### Seguridad
- **Vista en vivo de Mis Comprobantes: un operador ya no maneja el portal de ARCA.** El navegador
  de Fisherboy ya entró con la clave fiscal, que solo carga un admin. Ahora:
  - Admin y superadmin toman el control en cualquier momento, como antes.
  - Un operador solo cuando ARCA pide una persona (captcha o segundo factor), nunca con el control
    en manos de otro, y solo en el login de ARCA o en Mis Comprobantes. Fuera de ahí (el portal,
    desde donde se llega a cualquier servicio del contribuyente) recibe 403.
  - Cada clic o tecla queda en la auditoría con el CUIT y la página. Lo tipeado no se guarda.
  - El botón **Tomar el control** ya no aparece para el operador; para resolver un captcha no
    hace falta.
- **El token de Fisherboy y el de Factorum solo viajan al servidor para el que se cargaron.**
  Antes, cambiar solo la URL mandaba el token guardado (y, en Fisherboy, la clave fiscal de cada
  sincronización) al host nuevo. Ahora:
  - Cambiar a otro host exige cargar el token de nuevo (409 si no).
  - Si la URL viene por entorno (`FISHERBOY_URL`, `FACTORUM_URL`), no se cambia desde el panel.
  - El token del entorno solo se usa con la URL del entorno y no se copia a la base.
  - La URL no puede ser metadata de la nube, link-local ni llevar usuario y clave; fuera de la red
    interna tiene que ser https.
  - Hay un botón **Borrar token**, y cada cambio avisa por el webhook nuevo `conexion_cambiada`.
- **Catálogo de servicios: solo endpoints de ARCA y solo el superadmin.** El sobre SOAP lleva el
  Ticket de Acceso de WSAA del CUIT. Ahora:
  - Los endpoints tienen que ser https de `afip.gov.ar`, `afip.gob.ar` o `arca.gob.ar`. Se valida
    al guardar, antes de cada llamada y al leer el WSDL. Si hubiera uno de antes fuera de ARCA, no
    se usa y el log lo avisa al arrancar.
  - Lo edita solo un superadmin con sesión: ni el rol admin ni las claves de API (tampoco la
    maestra). Queda registrado quién hizo cada cambio y avisa por el webhook nuevo
    `catalogo_cambiado`.
  - Para pruebas con stubs locales existe `ARCANUM_CATALOGO_ENDPOINTS_LIBRES=1`. Nunca en un
    despliegue real.

## [2.1.12] - 2026-11-26

### Seguridad
- **El panel escapa todo lo que muestra.** Algunas vistas pintaban sin escapar datos que escribe un
  usuario de menor rol o que vienen de afuera: el nombre de un lote o de un cliente, el CAE de un
  comprobante importado por QR, la URL de un webhook, mensajes de error, entre otros. Un operador
  podía guardar ahí código que se ejecutaba con la sesión del admin que abría la vista. Se revisaron
  todas las vistas: el escape ahora cubre también comillas y `>`, y los botones que pasan un texto a
  una función (dar de baja una clave, ver el CSR, editar un servicio) lo pasan como literal seguro.
- **Validación en el servidor, como segunda barrera:**
  - Nombre de cliente: se rechazan `<`, `>` y caracteres de control (422). Acentos, ñ, comillas,
    `&`, puntos y paréntesis siguen valiendo.
  - Importar comprobante (QR o a mano): CUIT de 11 dígitos, CAE de 14, fecha, documento, números e
    importe con formato estricto (422). El mensaje de error ya no repite el valor recibido.
  - Lotes, marcar recibido: CAE y número solo dígitos.

## [2.1.11] - 2026-11-26

### Seguridad
- **El secreto de las sesiones del panel ya no sale de otras claves.** Antes, sin
  `ARCANUM_SESSION_SECRET`, las cookies se firmaban con la master key, con la clave de API o, sin
  ninguna de las dos, con un texto fijo que está en el código público: con eso cualquiera podía
  armarse una sesión de superadmin. Ahora se usa `ARCANUM_SESSION_SECRET`; si falta, Arcanum genera
  uno aleatorio y lo guarda en el volumen (`/data/session-secret`, permisos 0600), así sobrevive a
  los reinicios. Al actualizar, quien tenga el panel abierto tiene que volver a entrar.
  Las integraciones que usan clave de API no se enteran: no usan la cookie.
- **La clave de idempotencia vale por CUIT y entorno.** Antes era global: quien pudiera emitir o
  pedir la vista previa para un CUIT recibía el comprobante de otro CUIT si mandaba su misma clave.
  Ahora la clave de otro CUIT es como si no existiera, en la emisión (WSFEv1, WSFEX, WSMTXCA), la
  vista previa, la cola de contingencia y las emisiones en vuelo. Migración automática al arrancar:
  los índices únicos pasan a (cuit, entorno, clave); los datos existentes no cambian.

### Cambiado
- **Confirmaciones con el diálogo de Arcanum** en lugar del cuadro del navegador: guardar la master
  key, borrar la clave fiscal, restaurar la receta, cancelar o reemitir en contingencia, emitir un
  lote, dar de baja una clave de API y cambiar el entorno. Cada uno dice qué pasa si seguís, las
  acciones que borran van en rojo con el foco en Cancelar, y Escape o un clic afuera cancelan.

## [2.1.10] - 2026-11-26

### Agregado
- **Mis Comprobantes también se pliega por bloques**, igual que Análisis: Credencial de ARCA,
  Sincronizar, Navegador en vivo, Monotributo, Sincronizaciones y Comprobantes.
  - Se pliega tocando el título, y hay botones para plegar y desplegar todo.
  - Arcanum recuerda qué bloques dejaste plegados, en este navegador.
  - Una tarjeta plegada ocupa solo su título, aunque esté en una fila con otra.
- En Análisis también se pliega el listado de Comprobantes.

## [2.1.9] - 2026-11-26

### Agregado
- **Analisis: bloques plegables.** Tocando el titulo de un bloque (Por mes, Principales clientes y
  proveedores, Por tipo, Totales, Subtotales, Comprobantes) queda solo la cabecera; **Plegar todo**
  y **Desplegar todo** arriba. Cuales estan plegados se recuerda en el navegador y se mantiene al
  cambiar filtros. Los filtros y los indicadores quedan siempre a la vista.

### Corregido
- La flecha de los desplegables tapaba la ultima letra (por ejemplo, "Todos los tipos"): una regla
  general les dejaba 10px a la derecha y la flecha necesita 32px.

## [2.1.8] - 2026-11-26

### Corregido
- **Mas recibidos que daban "NO CONSTA" sin serlo:** las aseguradoras suelen facturar al **CUIL**
  (mismo numero que el CUIT, otro tipo de documento). Ahora, si ARCA rechaza con el CUIT, se prueba
  CUIL, DNI y consumidor final, en ese orden. Los "NO CONSTA" guardados antes vuelven a quedar
  pendientes una sola vez: cada resultado se guarda con un numero de criterio y solo se re-constata
  si el criterio cambio.

### Agregado
- **Tabla de comprobantes ordenable:** clic en el titulo de cualquier columna ordena ascendente y
  otro clic descendente. En Constatacion, ascendente pone primero lo que hay que mirar (apocrifos,
  no constan, sin constatar). El orden se recuerda en el navegador.
- **Mostrar u ocultar el motivo de ARCA** debajo de los "NO CONSTA" (sigue visible al pasar el
  mouse). Tambien se recuerda.

## [2.1.7] - 2026-11-26

### Corregido
- **Facturas B y C recibidas que daban "NO CONSTA" sin serlo.** Al constatar, Arcanum mandaba
  siempre tu CUIT como receptor, pero muchos comercios hacen la factura a tu DNI o como consumidor
  final, y WSCDC exige el mismo documento con el que se emitio. Ahora, si ARCA rechaza con el CUIT,
  se reintenta con el DNI (solo CUIT de persona humana) y como consumidor final; si alguna da OK,
  queda OK y se indica con cual. Los "NO CONSTA" ya guardados vuelven a quedar pendientes una sola
  vez, para re-constatarlos con este criterio.

### Agregado
- **Detener la constatacion de recibidos** (boton **Detener** y
  `POST /api/mis-comprobantes/:cuit/constatar/detener`). Corta entre un comprobante y el siguiente:
  lo constatado queda guardado y **Constatar recibidos** sigue desde lo pendiente.
- En la tabla, el motivo de ARCA se ve debajo de cada "NO CONSTA" (y al pasar el mouse).

## [2.1.6] - 2026-11-26

### Seguridad
- **El rol "lector" de Lockatus entraba a Arcanum como operador** y podía emitir. Arcanum
  buscaba "lectura" o "read" dentro del claim; "lector" no coincidía y caía en el rol por
  defecto, que era operador. Ahora el rol se toma por palabra exacta:
  - superadmin y admin quedan como están;
  - operador o editor pasan a operador;
  - lectura o lector pasan a lectura.

  Un valor desconocido queda en **lectura** (lo mínimo), y ya no basta con que el claim
  "contenga" admin. `ARCANUM_OIDC_DEFAULT_ROLE` sigue sirviendo para elegir otro rol por defecto.
  Lockatus 0.1.7 declara para Arcanum los roles superadmin, admin, operador y lectura: desde
  ahí se da superadmin, el rol que crea usuarios y cambia topes, receta y conexión con Fisherboy.

### Agregado
- **Tabla de topes de Monotributo** ("Ver y cargar topes" en la tarjeta de Monotributo): las
  11 categorías con su vigencia y su fuente.
  - **Descargar plantilla** baja un CSV con los topes cargados, listo para editar en Excel.
  - **Importar CSV** la vuelve a cargar y acepta formato argentino, puntos de miles y "$".
  - Antes de guardar se revisa que estén las 11 categorías y que cada tope sea mayor que el
    anterior.
  - Cambiarlos sigue siendo de superadmin; el resto los ve y descarga la plantilla.
  - API: `GET /api/monotributo/categorias/plantilla.csv`. El `PUT` acepta `{ csv, vigencia, fuente }`.

## [2.1.5] - 2026-11-26

### Corregido
- **DESPLIEGUE.md, Factorum:** decía que un `403` al constatar era por usar una clave de rol
  `lectura`. Desde la 2.1.0 esa clave alcanza: un `403` es un CUIT que no está entre los
  permitidos de la clave.

## [2.1.4] - 2026-11-26

### Corregido
- **"Constatar recibidos" parecía no hacer nada.** Constataba todos los recibidos pendientes
  contra ARCA en un solo pedido, de a uno y con pausa, y guardaba recién al final. Con cientos de
  recibidos eran minutos con la pantalla en "Constatando…", y si el proxy cortaba el pedido no se
  veía ningún resultado. Ahora corre en segundo plano en el servidor:
  - guarda cada resultado apenas lo tiene, así que si se corta, lo hecho queda;
  - la pantalla muestra una barra de progreso ("Constatando con ARCA: 14 de 33"), el comprobante
    que está consultando y los OK, los que no constan, los errores y los emisores apócrifos a
    medida que salen, y refresca el listado mientras avanza;
  - el botón queda trabado mientras corre y, al volver a la pantalla, retoma el progreso.
- Constata **solo los recibidos que pasan los filtros** que estás mirando (período, proveedor,
  tipo, búsqueda), no todos los del CUIT. Los que dan error de ARCA no se guardan y se
  reintentan la próxima vez.
- API: `POST /api/mis-comprobantes/:cuit/constatar` ahora devuelve 202 y arranca el trabajo
  (`{ filtros }` opcional). `GET` en la misma ruta devuelve el progreso. Hay un solo trabajo
  por CUIT a la vez (409 si ya hay uno corriendo).

## [2.1.3] - 2026-11-25

### Cambiado
- **El header tiene más aire:** 18 px arriba y abajo y más margen a los costados (en celular,
  14 px). El panel lateral y la esquina curva siguen pegados justo debajo, también al hacer scroll.

## [2.1.2] - 2026-11-25

### Agregado
- **Análisis de Mis Comprobantes**, con su propio ícono en la barra lateral (aparece cuando hay
  comprobantes bajados). Para el período elegido muestra:
  - indicadores: facturado (con las notas de crédito restadas y la variación contra el período
    anterior), notas de crédito, comprado, IVA crédito y débito, y resultado bruto;
  - un gráfico por mes de lo facturado contra lo comprado;
  - los principales clientes y proveedores, con cuánto pesa el primero;
  - los totales por tipo de comprobante y del período;
  - los subtotales por mes y contraparte, que se abren y se cierran.

  Todo filtra con un clic: un mes, un cliente o proveedor, un tipo o un indicador. Cada filtro
  queda como un chip para sacarlo, y el listado de abajo y el CSV siguen los mismos filtros.
  También se filtra por período (12 meses, este mes, este año, año anterior o a medida), por
  clase (facturas, notas de crédito, notas de débito) y por texto (nombre o CUIT). La moneda
  extranjera se pasa a pesos al tipo de cambio del comprobante.
- API: `GET /api/mis-comprobantes/:cuit/analisis`. El listado y el CSV aceptan `clase`, `cbte`,
  `contraparte` y `q`, siempre como parámetros de SQL.

## [2.1.1] - 2026-11-25

> Requiere **Fisherboy 1.12.0** o superior (paso de receta `fetch`). Actualizá Fisherboy antes.

### Cambiado
- **Mis Comprobantes pide los datos directo a ARCA.** El robot ya no maneja el calendario, el
  boton Buscar, la tabla ni el boton de exportar CSV, que era donde se trababa. Despues del login
  entra a la seccion (Emitidos o Recibidos) y pide los comprobantes con la misma llamada que hace
  la pagina al apretar Buscar (`generarConsulta` y `listaResultados`), que devuelve todo en JSON
  en menos de un segundo. Es como trabajan los demas robots de Mis Comprobantes. Verificado
  sobre ARCA real: 140 emitidos y 199 recibidos de un año. La receta paso de 9 pasos frágiles a 2.
- Arcanum lee ese JSON por posicion, con las columnas que define la propia pagina de ARCA
  (49 en Emitidos, 52 en Recibidos). Si ARCA cambia el formato o devuelve un error, la corrida
  falla con el motivo, nunca con un cero silencioso. El CSV y el ZIP se siguen leyendo.

### Agregado
- **Pantalla del robot al fallar.** Cuando una corrida falla, Arcanum guarda la ultima foto del
  navegador de Fisherboy antes de cerrar la sesion, y en Sincronizaciones aparece **Ver
  pantalla**. La imagen queda aparte del detalle de la corrida, respeta los permisos por CUIT y
  se borra a los 30 dias.

### Licencia
- **Arcanum pasa a licencia MIT** (antes Apache-2.0): cualquiera puede usarlo, modificarlo y
  comercializarlo manteniendo el aviso de copyright. El aporte de un tercero en
  `src/services/apoc.js`, hecho bajo Apache-2.0, conserva su aviso al final de LICENSE.

### Corregido
- Mientras la corrida espera a una persona (captcha u OK), el control de "sin avance" ya no puede
  cortarla aunque el servidor tarde en responder.
## [2.1.0] - 2026-11-25

### Nuevo
- **Facturas recibidas con Factorum.** Arcanum se conecta con Factorum, el lector de facturas
  de la suite (QR, texto, OCR e IA opcional), igual que con Fisherboy: `FACTORUM_URL` y
  `FACTORUM_TOKEN`, o desde el menu **Factorum (facturas recibidas)** (superadmin), con el token
  cifrado y que nunca vuelve por la API.
- **Pestana Facturas recibidas** (aparece cuando Factorum responde): **verificar una factura**
  con su veredicto en color (valida, invalida, apocrifa, con errores o no verificable), los
  datos clave y los hallazgos, sin guardarla; **subir lotes** (varios archivos o un ZIP) con el
  cliente, IA y constatar; avance de cada lote; tabla de comprobantes con filtros y totales;
  panel de **revision** para corregir campos y aprobar, con el archivo original a un clic; y
  descarga en **Excel** y **CSV**.
- **API** `/api/factorum/...`: `salud`, `config`, `verificar`, `lotes`, `comprobantes` (ver,
  corregir y aprobar, archivo original), `resumen` y `export.xlsx` / `export.csv`. Leer lo
  puede cualquier rol; verificar, subir y corregir, operador o mas. Respeta el **scope por
  CUIT**: cada usuario o clave ve solo sus clientes, y verificar usa su unico CUIT como
  consultante si no se indica otro.
- **MCP**: `facturas_recibidas`, `factura_recibida`, `resumen_facturas_recibidas` y
  `verificar_factura` (18 en total, todas de solo lectura; verificar no guarda nada). Sin
  Factorum configurado devuelven un error claro.
- `docker-compose.factorum.yml` para levantar Factorum (con su Postgres y Ollama opcional, perfil
  `ia`) junto a Arcanum. En DESPLIEGUE.md, como darle a Factorum su clave de Arcanum: rol
  `lectura` acotado a los CUITs que constatan.
- `POST /api/constatacion` (constatar una lista, sin guardar nada) ahora se permite al rol
  `lectura`, como la vista previa: solo consulta WSCDC y apocrifos. Respeta los CUITs permitidos
  de la clave. Constatar los recibidos de Mis Comprobantes, que guarda el resultado, sigue
  exigiendo operador.

## [2.0.9] - 2026-11-25

### Corregido
- **Mis Comprobantes se abre por el buscador del portal de ARCA.** La receta tocaba el primer
  link que dijera "Mis Comprobantes", y el carrusel de Novedades del portal puede tener un
  video con ese nombre que abre YouTube (Fisherboy lo bloquea y la corrida fallaba en el paso
  8). Ahora escribe "Mis Comprobantes" en el buscador y toca ese resultado, que esta siempre,
  aunque el servicio no figure en "Mas utilizados". Verificado sobre el portal real.
- En la credencial de ARCA, el campo de la clave fiscal quedaba mas abajo que el del CUIT:
  la aclaracion "dejala vacia para no cambiarla" paso al texto de ayuda del campo.

## [2.0.8] - 2026-11-25

### Cambiado
- **Mis Comprobantes corre como RPA puro, sin IA generativa.** La receta tiene todos sus
  pasos verificados sobre la pagina real de ARCA, asi que la IA de respaldo de Fisherboy queda
  apagada: si un paso falla, la corrida termina enseguida con un error claro, no se manda la
  pagina de ARCA a ningun modelo y no hay costo por intento. Se puede volver a habilitar con
  `ARCANUM_MC_IA=1`.

## [2.0.7] - 2026-11-25

### Corregido
- **Mis Comprobantes no encontraba el boton para exportar.** La receta buscaba la clase
  `.buttons-csv`, que el boton de ARCA no tiene; ahora lo busca por su titulo
  ("Exportar como CSV"), verificado sobre la pagina real.
- **La descarga reintenta una vez.** ARCA arma el ZIP en su servidor y el primer pedido puede
  responder 503; la receta hace un intento, espera 5 segundos y vuelve a pedirlo. Si salen
  los dos archivos, el guardado no duplica comprobantes.
- Cuando la receta termina sin descargar nada, la corrida ahora guarda el registro de
  Fisherboy para poder ver que paso.

## [2.0.6] - 2026-11-25

### Corregido
- **Mis Comprobantes buscaba solo el dia de ayer.** El campo de fecha de ARCA es un calendario
  que lee lo escrito recien cuando detecta una tecla; la receta cambiaba el texto sin teclas y
  ARCA buscaba con su fecha por defecto (ayer). Ahora la receta toca una tecla despues de
  cargar el rango y la busqueda sale con el periodo pedido.

## [2.0.5] - 2026-11-25

### Cambiado
- **Mis Comprobantes sincroniza de forma incremental.** La primera vez baja los ultimos 12
  meses (o desde la fecha que elijas, para traer mas historia) y lo guarda en la base. Las
  siguientes, manuales o la diaria, arrancan en lo ultimo que se bajo de cada tipo, con 30
  dias de solape (`ARCANUM_MC_SOLAPE_DIAS`) para tomar lo que ARCA muestra tarde; lo repetido
  no se duplica. Si un dia la diaria falla, la siguiente retoma desde donde quedo.
- La tarjeta **Sincronizar** propone ese rango y dice hasta que fecha esta bajado cada tipo.

## [2.0.4] - 2026-11-25

### Corregido
- **Mis Comprobantes ya no se queda esperando un OK que nadie ve.** Fisherboy frena antes de
  tocar un boton que podria no deshacerse (todo boton de envio, como "Buscar") y pide un OK.
  Arcanum no conocia ese estado: la corrida parecia "Operando ARCA" sin avanzar hasta
  cortarse. Ahora los botones que solo consultan (Buscar, Consultar, Filtrar) se aprueban
  solos, y para cualquier otro la vista en vivo muestra "Pide tu OK" con el boton en
  cuestion y las opciones **Si, dale** / **No**, avisa por webhook y no corta la corrida
  mientras espera.
- **El paso que abre Mis Comprobantes no toma mas el link al video de YouTube** que el
  portal de ARCA tiene con el mismo nombre (Fisherboy lo bloqueaba y habia que recurrir a
  la IA).

## [2.0.3] - 2026-11-25

### Agregado
- **Se ve en que va la sincronizacion de Mis Comprobantes.** Mientras corre, la vista en vivo
  y la tabla de sincronizaciones dicen el paso de la receta (por ejemplo "Emitidos · Paso 13
  de 16: Cargar el rango de fechas"), si ese paso fallo y la IA lo esta reintentando, y hace
  cuanto fue el ultimo avance. Asi se distingue una corrida lenta de una trabada.
- **Una corrida trabada se corta sola.** Si el registro de Fisherboy no avanza en 5 minutos
  (`ARCANUM_MC_SIN_AVANCE_MIN`) y no hay una persona al mando, la sesion se cierra y el error
  dice en que paso quedo y por que fallo, en vez de esperar los 25 minutos del tope.

## [2.0.2] - 2026-11-25

### Cambiado
- **La casilla de sincronizacion diaria dice a que hora corre** (por ejemplo "todos los dias
  a las 6:00"), tomando la hora real del servidor (`ARCANUM_MC_HORA`, hora argentina). Si el
  servidor tiene la sincronizacion automatica apagada, la pantalla lo avisa.

### Corregido
- **Un valor invalido en `ARCANUM_MC_HORA` ya no apaga la corrida diaria.** Antes, algo como
  `ARCANUM_MC_HORA=abc` o `24` hacia que la sincronizacion de Mis Comprobantes no corriera
  nunca; ahora se usa la hora por defecto (6:00).

## [2.0.1] - 2026-11-25

### Corregido
- **El menu de la derecha (los tres puntitos) se salia de la pantalla** y aparecia una barra de
  scroll horizontal. Ahora se abre hacia la izquierda, alineado con el boton.
- **Mis Comprobantes solo aparece si Fisherboy esta configurado.** Sin la URL y el token de
  Fisherboy, la seccion no se muestra en el panel lateral (no podia bajar nada). Aparece sola
  cuando se cargan `FISHERBOY_URL` y `FISHERBOY_TOKEN`, o cuando un superadmin guarda la
  conexion desde el menu **Fisherboy y Mis Comprobantes**.

## [2.0.0] - 2026-11-25

### Cambiado
- **Nueva interfaz.** Arcanum 2.0 cierra el rediseño que empezo en la 0.10.10: menu de
  secciones al costado y una pantalla mas limpia, con el acabado final que sigue.
- **Header y panel lateral forman una sola superficie.** Se sacaron la linea de abajo del
  header y la linea derecha del panel de secciones: los dos comparten el mismo fondo y el
  contenido queda como un panel encastrado, con la esquina de arriba a la izquierda curva.
  La esquina se mantiene en su lugar al hacer scroll y acompana al panel cuando se achica a
  iconos. En el celular, donde el panel se abre encima, no hace falta y no aparece.
- **Botones de rayitas y de menu (los tres puntitos) planos.** Ya no van dentro de un
  recuadro: son iconos sueltos que se sombrean suavemente al pasar el mouse y muestran el
  anillo de foco al navegar con el teclado.

## [0.10.11] - 2026-11-25

### Corregido
- El contenido de cada seccion ya no queda pegado a la barra de arriba: tiene su margen
  superior (en el celular, un poco menor).

## [0.10.10] - 2026-11-25

### Cambiado
- **Menu de secciones al costado.** Las 11 secciones dejan la barra de arriba y pasan a un
  panel lateral agrupado (Facturar, ARCA, Administracion), cada una con su icono. El boton
  de rayitas, arriba a la izquierda, lo achica a una barra de solo iconos (el nombre aparece
  al pasar el mouse) y lo vuelve a extender; Arcanum recuerda como lo dejaste. En el celular
  el panel se abre encima del contenido y se cierra al elegir una seccion. La barra de
  arriba queda con el logo, la seccion actual y el menu de la derecha.

### Corregido
- Despues de actualizar Arcanum, el navegador podia seguir usando la hoja de estilos vieja
  hasta 24 horas. Ahora la direccion del CSS lleva la version, asi cada version nueva se
  baja sola.

## [0.10.9] - 2026-11-24

### Corregido
- **El grafico "Emisiones (14 dias)" del Panel muestra los 14 dias.** Antes solo llegaban
  los dias con emisiones, asi que con un unico dia la barra ocupaba todo el ancho y se veia
  como una franja de color. Ahora hay una barra por dia (los dias sin emisiones quedan en
  cero sobre la linea de base), con las fechas de inicio y fin y el maximo por dia.

## [0.10.8] - 2026-11-24

### Seguridad
- **Dependencias sin vulnerabilidades conocidas** (`npm audit` en cero):
  - `node-forge` 1.4.0 -> 1.4.3: firma del login con ARCA (WSAA) y certificados. Corrige,
    entre otros, falsificacion de firmas RSA y saltos en la validacion de certificados.
  - `nodemailer` 6 -> 10.1.7: avisos por email. Corrige inyeccion de cabeceras y comandos
    SMTP, envio a dominios no previstos y denegaciones de servicio. Sin cambios en la
    configuracion: sigue usando las mismas variables `ARCANUM_SMTP_*`.
  - `fast-xml-parser` 4 -> 5.12.0: lectura de las respuestas de ARCA. Mismo resultado que la
    version anterior sobre las respuestas de ARCA (verificado); corrige un consumo de CPU
    cuadratico con XML mal formado.
  - Herramientas de desarrollo (`brace-expansion`, `js-yaml`, via eslint): fuera de la imagen.
- Las dependencias quedan fijadas a una version exacta, con al menos dos semanas de
  publicada, para que un build no tome sola una version recien salida.

## [0.10.7] - 2026-11-24

### Corregido
- **Facturar en produccion ya conecta con ARCA.** El servidor de wsfev1
  (`servicios1.afip.gov.ar`) negocia una clave Diffie-Hellman de 1024 bits que Node 24
  rechaza por defecto (`ERR_SSL_DH_KEY_TOO_SMALL`), asi que la vista previa y la emision
  fallaban con "fetch failed". Ahora solo las conexiones a ARCA (`*.afip.gov.ar`,
  `*.afip.gob.ar`, `*.arca.gob.ar`) aceptan esa clave (`SECLEVEL=1`, con TLS 1.2 como
  minimo y certificado verificado). Webhooks, login con Lockatus y cualquier otro destino
  siguen con la seguridad por defecto. Si pusiste `NODE_OPTIONS=--tls-cipher-list=...`
  en el servicio como parche, sacala: ya no hace falta y relajaba todas las conexiones.
- Un fallo de conexion con ARCA dice la causa real (por ejemplo `ECONNREFUSED` o
  `ERR_SSL_DH_KEY_TOO_SMALL`) en lugar de solo "fetch failed".

## [0.10.6] - 2026-11-20

### Seguridad
- **Ninguna credencial generada va al log.** Sin `ARCANUM_ADMIN_PASS`, la contrasena del
  primer superadmin queda en `/data/admin-clave-inicial`; sin `ARCANUM_API_KEY`, la clave de
  API generada queda en `/data/api-key-generada`. Los dos archivos son legibles solo por la
  app y el log dice como leerlos desde la consola del servicio. Antes se imprimian en los
  registros, que ve cualquiera con acceso al panel.
- La clave de API generada ahora **sobrevive a los reinicios** (antes cambiaba en cada uno).
- Si la contrasena generada no se puede guardar, el superadmin no se crea (nadie podria
  entrar): el log pide definir `ARCANUM_ADMIN_PASS` y reiniciar.

## [0.10.5] - 2026-11-20

### Cambiado
- **La version se ve apenas levanta**: lo primero que escribe el contenedor en los registros de
  EasyPanel (Resumen) es un cartel con la version, la fecha y que cambia, cortado al ancho para
  leerlo sin scroll lateral. Antes salia al final del arranque, en renglones que se cortaban.

## [0.10.4] - 2026-11-20

### Cambiado
- **Node 24 LTS**: la imagen pasa de `node:22-slim` a `node:24-slim` (24.22.3, fijada por digest).
  Requisito minimo `node >= 22` (Node 20 ya no tiene soporte).
- CI: acciones de GitHub actualizadas a sus versiones que corren sobre Node 24 (checkout v7,
  setup-node v7, login v4, metadata v6, setup-buildx v4, build-push v7); se va el aviso de Node 20.

## [0.10.3] - 2026-11-20

### Nuevo
- **Cada deploy dice que version es y que cambia**: al arrancar, el log del contenedor (lo que se
  ve en EasyPanel) muestra la version y sus novedades; la UI avisa "Arcanum se actualizo a la
  vX.Y.Z" con lo que cambio desde la ultima version que viste, y el menu tiene **Novedades**
  (tambien en Acerca de). `GET /api/novedades?desde=X.Y.Z`.
- El CI etiqueta la imagen con la version (`ghcr.io/.../arcanum:X.Y.Z`, ademas de `:latest`),
  crea el Release vX.Y.Z en GitHub con las notas del CHANGELOG y las muestra en el resumen de la
  corrida. Sin la seccion de la version en el CHANGELOG el build no sale.
## [0.10.2] - 2026-11-20

### Corregido
- Por API vale lo mismo que en la UI: WSMTXCA tambien completa nombre y domicilio del receptor
  con CUIT desde el padron al emitir (WSFEv1 ya lo hacia), y el PDF (`GET /api/comprobantes/.../pdf`,
  una sola ruta para UI y API) completa emisor y receptor.
- OpenAPI documenta `receptorNombre`, `receptorDomicilio`, `condicionIvaReceptor`, `condicionVenta`,
  `items`, `pdf` y `contingencia` en la emision.

## [0.10.1] - 2026-11-20

### Corregido
- **PDF con datos del encabezado vacios**: razon social, domicilio y condicion frente al IVA del
  emisor se completan desde el padron de ARCA (boton **Traer de ARCA** en Datos fiscales, y al
  generar el PDF si faltan), sin pisar lo cargado a mano. Nombre y domicilio del receptor con CUIT
  se toman del padron al emitir y al generar el PDF de un comprobante ya emitido (con tope de
  espera: nunca frena la emision). Ingresos Brutos e inicio de actividades (que ARCA no expone por
  web service) se cargan en Datos fiscales; la vista previa avisa lo que falta.
- **Factura C con "Responsable Inscripto"**: sin condicion cargada, el emisor de una C sale como
  "Responsable Monotributo".
- Domicilio largo del receptor ya no se sale del recuadro en el modelo ARCA.
- Contingencia sin `idempotencyKey` del cliente: el primer intento y la cola usan la misma clave
  (podia salir un segundo CAE para la misma venta tras un corte; lo encontro el E2E).

### Nuevo
- Emitir (UI): campos de nombre y domicilio del receptor (la vista previa los llena del padron).
- MCP: `receptorDomicilio` en la emision. `GET /api/tenants/:cuit/emisor` devuelve `faltan`;
  `POST /api/tenants/:cuit/emisor/completar`.

## [0.10.0] - 2026-11-20

### Nuevo
- **Cola de emision (contingencia)**: con `contingencia: true` (o el tilde en Emitir), si ARCA
  no responde el comprobante queda en cola (202) y sale solo cuando vuelve. Antes de reintentar
  se consulta en ARCA el numero que se habia intentado: si el CAE ya se otorgo, se **adopta**
  (nunca dos CAE para la misma venta). La fecha nunca se cambia sola: si ARCA ya no la acepta
  (5 dias productos, 10 servicios) queda "necesita tu decision". Pestana **Contingencia**,
  `GET /api/cola`, reintentar, cancelar, MCP `cola_emision`.
- **CAEA opcional por CUIT** (apagado por defecto): pide el CAEA de cada quincena, lo usa solo si
  ARCA sigue sin responder pasados N minutos (y nunca tras un intento ambiguo con CAE), en el
  punto de venta CAEA (validado en ARCA), informa lo emitido y los "sin movimiento", y avisa a 2
  dias de la fecha tope. QR del PDF con `tipoCodAut` A.
- **Traer lo emitido por fuera de Arcanum** (`POST /api/wsfev1/sincronizar` y diario): recorre
  desde el ultimo numero de ARCA hacia atras, trae lo que falta (huecos incluidos) y avisa si un
  comprobante no coincide.
- **Backups cifrados diarios** (AES-256-GCM, clave derivada de la master key o
  `ARCANUM_BACKUP_KEY`), retencion de 14, descarga para superadmin, restauracion con simulacro
  (`src/tools/restaurar-backup.js`) y aviso hasta confirmar que la master key esta guardada
  fuera del servidor.
- Eventos `comprobante_encolado`, `cola_requiere_humano`, `caea_obtenido`,
  `caea_informe_pendiente`, `caea_informe_error`, `emitidos_por_fuera`, `backup_creado`,
  `backup_fallo`.
- Stub local de ARCA (`scripts/arca-stub.js`) para pruebas de punta a punta, con modos caido y
  lento (`ARCANUM_ENDPOINT_WSAA` / `ARCANUM_ENDPOINT_WSFEV1`, solo homologacion).

## [0.9.5] - 2026-11-20

### Corregido
- PDF modelo ARCA: el CAE ya no toca el borde de la hoja y el texto bajo el isologo se lee.

## [0.9.4] - 2026-11-20

### Nuevo
- **PDF igual al de ARCA** ("Comprobantes en linea"), ahora el modelo por defecto: ORIGINAL,
  DUPLICADO y TRIPLICADO, mismos recuadros, rotulos, tabla (con alicuota y subtotal con IVA en
  la A), totales e importes sin separador de miles. El diseno anterior sigue como modelo
  "arcanum".
- **Nombre del archivo**: por defecto el de ARCA (`CUIT_TIPO_PV_NUMERO.pdf`), o una plantilla
  con `{receptor}`, `{numero}`, `{pv}`, `{letra}`, `{tipo}`, `{fecha}`, `{cuit}` y `{total}`.
- Se eligen al facturar (`pdf: { modelo, nombreArchivo }` en el cuerpo, o en Emitir) y quedan
  guardados con el comprobante. La descarga acepta `?modelo=`, `?nombre=` y `?copias=1..3`.

## [0.9.3] - 2026-11-20

### Corregido
- PDF: la linea del encabezado ya no tacha el "COD. xx" debajo de la letra, y los totales
  siguen a la tabla de items en vez de quedar fijos abajo (sin hueco con pocas lineas).

## [0.9.2] - 2026-11-20

### Corregido
- **WSMTXCA (Factura con detalle)**: la condicion de IVA del receptor iba como
  `condicionIVAReceptorId` y al final del comprobante; en el WSDL es `condicionIVAReceptor` y va
  despues del documento del receptor. Faltaba `cancelaEnMismaMonedaExtranjera` en moneda
  extranjera (RG 5616).
- **WSFEX (Exportacion)**: faltaba `CanMisMonExt` (RG 5616), obligatorio porque la moneda de una
  factura E siempre es extranjera. Por defecto `S`; `pagaEnMonedaExtranjera: false` lo pasa a `N`.
- Los dos pedidos se validan ahora contra sus WSDL reales (`test/fixtures/`), como WSFEv1.

## [0.9.1] - 2026-11-20

### Corregido
- **Emitir con WSFEv1 fallaba en ARCA** con `NullReferenceException` en `FECAESolicitar`: el
  pedido usaba tres nombres de elemento que no existen en el WSDL (`FeCAECabRequest` en vez de
  `FeCabReq`, `FECAEDetRequest/FECAEDetalle` en vez de `FeDetReq/FECAEDetRequest` y `CbteFecha`
  en vez de `CbteFch`). ARCA ignora lo que no conoce y le llegaba la cabecera vacia. Afectaba a
  Emitir, a la API y a los lotes. Ahora un test valida el pedido, nombre por nombre y en orden,
  contra el WSDL real de ARCA guardado en `test/fixtures/wsfev1.wsdl`.

## [0.9.0] - 2026-11-19

### Nuevo
- **Mis Comprobantes** (emitidos y recibidos) bajados de la pagina de ARCA con la sesion de
  agente de **Fisherboy 1.9.0**: receta editable, IA de respaldo opcional que nunca ve la clave,
  pausa ante captcha y **navegador en vivo** en la UI con tomar el control y devolverlo.
  Guardado sin duplicados, export CSV y sincronizacion diaria (`ARCANUM_MC_HORA`).
- **Clave fiscal** por CUIT cifrada con la master key, que no vuelve por la API ni queda en logs.
  Si ARCA la rechaza, la credencial se **bloquea** y no se reintenta hasta recargarla (evita que
  una clave mala bloquee la clave fiscal en ARCA).
- **Topes de Monotributo** con todo lo facturado (Mis Comprobantes + Arcanum, sin duplicar, NC
  restan), semaforo 80/100, categoria sugerida, topes editables con vigencia, aviso
  `tope_monotributo` y recordatorio de recategorizacion.
- **Constatacion masiva** de recibidos (WSCDC + apocrifos), por lista, CSV o boton.
- **MCP**: `mis_comprobantes`, `topes_monotributo` y `constatacion_recibidos` (13 en total, todas
  de solo lectura).
- Eventos `mis_comprobantes_sincronizado`, `mis_comprobantes_fallo` y `tope_monotributo`.
- `docker-compose.fisherboy.yml` para levantar Fisherboy junto a Arcanum.

## [0.8.0] - 2026-11-18

### Nuevo
- **5 herramientas MCP mas, todas de solo lectura**: `riesgo_fiscal` (semaforo padron A5 +
  apocrifos con comprobante sugerido), `comprobantes_recientes`, `comunicaciones_ventanilla`
  (solo el listado: no las marca como leidas), `vencimiento_certificado` y
  `vista_previa_comprobante`. Total 10.
- **Vista previa de emision** (`POST /api/wsfev1/comprobantes/vista-previa` y boton en Emitir):
  valida importes, IVA, tipo, receptor con su padron, condicion de IVA, fecha y RG 5866,
  sugiere la letra y muestra el numero que le tocaria, sin emitir ni reservar numero.
- **Claves de API**: vencimiento opcional, rotacion con dias de gracia, limite de pedidos por
  minuto (429 con Retry-After) y panel de uso por clave (pedidos, errores, rechazos, CUITs,
  operaciones, ultimos pedidos).
- **Alertas de uso anomalo** por clave (barrido de CUITs o muchos rechazos) con el evento
  `clave_anomala`.
- **Avisos proactivos**: eventos `comunicacion_nueva` (e-Ventanilla, revision cada hora con
  linea de base), `clave_por_vencer` y `clave_anomala`; boton "Probar" en Webhooks.
- **Cache del padron** de una hora (`ARCANUM_PADRON_CACHE_S`), con `?fresco=1` para forzar.
- **Prueba de emision en homologacion**: `src/tools/prueba-homologacion.js` saca un CAE de
  prueba y verifica numeracion, CAE en ARCA e idempotencia. Pasos en DESPLIEGUE.md.

### Corregido
- La pantalla Emitir no mandaba `condicionIvaReceptor` (obligatoria por RG 5616) ni clave de
  idempotencia: ahora manda las dos, y un doble clic ya no puede sacar dos CAE.
- `riesgo_fiscal` y `/api/contribuyente` sugieren la letra con la condicion del emisor de ESE
  CUIT (antes, solo la global por variable de entorno).

### Tests
- `test/mejoras.test.js` (20 tests): cache, limite, anomalias, vista previa, estado de claves,
  excepcion de solo lectura. Total 67.

## [0.7.0] - 2026-11-18

### Nuevo
- **Servidor MCP de solo consulta** en `POST /mcp` (JSON-RPC 2.0, Streamable HTTP, sin estado)
  para asistentes como SecretarIA. Herramientas: `padron`, `comprobante`, `ultimo_comprobante`,
  `puntos_de_venta` y `estado_arca`, todas marcadas `readOnlyHint`. No expone la emision ni el
  motor generico. Corte por llamada a los 80 s (`ARCANUM_MCP_TIMEOUT_MS`) con error claro,
  respuestas recortadas por debajo de 20.000 caracteres y siempre como datos JSON.
- **Claves de API con rol** (`lectura`, `operador`, `admin`), CUITs permitidos opcionales y baja
  individual. Se guardan como hash SHA-256 y se muestran una sola vez. Panel en
  Usuarios > Claves de API y endpoints `/api/claves`.
- La clave (maestra o de la tabla) se acepta tambien como `Authorization: Bearer <clave>`.
- Encabezado `Idempotency-Key` en las emisiones de WSFEv1, WSFEX y WSMTXCA.

### Seguridad
- **Regla de solo lectura que falla cerrada**: el rol `lectura` (usuario o clave) solo puede
  hacer GET/HEAD en toda la API, incluidas las rutas futuras.
- `/api/ws/{servicio}/{op}` exigia solo autenticacion: un usuario `lectura` podia invocar
  `FECAESolicitar`. Ahora requiere rol operador o superior.
- Faltaba el chequeo de CUIT permitido en `GET /api/wsfev1/parametros`, `/ultimo-autorizado`,
  `/consultar` y en `/api/wsaa`; `DELETE /api/wsaa` ahora pide rol operador.
- `/mcp` solo acepta clave (nunca la cookie del panel) y rechaza Origin ajeno: sin CSRF.
- El registro de peticiones nunca guarda encabezados, claves ni cuerpos.

### Confiabilidad
- La verificacion de idempotencia se repite dentro del lock de emision: dos reintentos
  simultaneos con la misma clave ya no pueden sacar dos CAE.

### Tests
- `test/mcp.test.js` (20 tests): protocolo MCP, catalogo de herramientas, parsers, claves y
  regla de solo lectura. Total 47.

## [0.6.3] - 2026-07-14

### Confiabilidad (cierre de los 2 hallazgos bajos de la auditoria)
- **Numeracion sin carrera**: la emision (WSFEv1, WSFEX, WSMTXCA) se serializa por punto de
  venta con un `pg_advisory_xact_lock` (nuevo helper `db.withLock`), igual que el token WSAA.
  Evita que dos requests concurrentes lean el mismo "ultimo autorizado" y colisionen el numero.
- **TOCTOU en el facturador**: `emitirItem` ahora reclama el item de forma atomica
  (`UPDATE ... WHERE estado IN ('pendiente','solicitado') RETURNING`, estado transitorio
  'emitiendo'); si la emision falla, el item vuelve a 'pendiente' para reintentar. Verificado.

## [0.6.2] - 2026-07-14

### Tests
- Cobertura para los modulos nuevos (test/nuevos.test.js, 17 tests): reglas-comprobante
  (sugerencia de letra A/B/C), importar.parseQr (decodifica QR de ARCA / rechaza basura),
  engine.toXml (serializacion + rechazo de claves invalidas / inyeccion XML), y helpers de
  lotes (n/pInt anti-NaN, alicuotaId por tasa, aging verde/amarillo/rojo, parseCsv, normItem).
  Total 27 tests (antes 10).

## [0.6.1] - 2026-07-14

### Seguridad (auditoria + remediacion)
- **IDOR multi-tenant en /api/lotes (CRITICO/ALTO)**: el bloque del facturador no aplicaba
  `assertCuitAllowed`, permitiendo a un usuario scoped por `cuit_allow` leer/emitir/exportar
  lotes de OTRO CUIT (incl. sacar CAE real bajo certificado ajeno). Ahora toda ruta `/api/lotes`
  resuelve el CUIT dueno y valida contra el principal; el listado exige `?cuit` para usuarios
  scoped. Verificado (403 cross-tenant, 200 propio).
- **Cert ajeno (MEDIO)**: `/api/apoc`, `/api/padron`, `/api/contribuyente` firmaban el TRA con
  el certificado de la representada sin `assertCuitAllowed`. Agregado.
- **Import bajo CUIT arbitrario (MEDIO)**: la importacion por QR persistia bajo el CUIT emisor
  del QR; ahora persiste bajo el CUIT consultante (autorizado), con el emisor en `raw.cuitEmisor`.
- **Inyeccion XML por claves (BAJO)**: `engine.toXml` valida cada clave como NCName.
- **Robustez**: `pInt`/`n` rechazan NaN (evita 500 al cargar lote y facturas $0 silenciosas);
  la alicuota IVA del facturador se infiere de la tasa (no hardcodeada a 21%); wsmtxca deriva
  `importeIva`/`alicuotasIva` de los subtotales para el PDF.
- Informe completo (13 hallazgos) en AUDIT-arcanum-2026-07-14.md (no versionado).

## [0.6.0] - 2026-07-14

### Agregado
- **Facturador masivo** (nueva seccion "Facturador"): lotes de facturacion con
  seguimiento y **semaforo de antiguedad** (verde <5d, amarillo 5-15d, rojo >15d).
  - Cargar lote por CSV o `items[]` (una fila por profesional/cliente).
  - Maquina de estados por item: pendiente -> solicitado -> emitido | recibido | rechazado.
  - **Emitir el CAE** de un item o de todo el lote (usa WSFEv1, numero auto, idempotente).
  - **Marcar recibido** (el profesional emitio y te mando su comprobante).
  - **Solicitar por email** al profesional (SMTP).
  - Export CSV con dias pendientes y semaforo. Perfiles pyme / asociacion.
  - `GET/POST /api/lotes`, `GET /api/lotes/:id`, `/emitir`, `/items/:id/(emitir|recibido|solicitar)`, `/export.csv`.
  - Verificado end-to-end (crear, aging, recibido, export, emision hasta el nivel de cert).

### Comparado con ArcanumPro
- Su facturador trackea; el nuestro ademas **emite el CAE real** integrado (WSFEv1),
  resuelve el numero solo, es idempotente y computa el aging en el server.

## [0.5.0] - 2026-07-08

### Agregado (inspirado en ArcanumPro, mejorado)
- **Multi-emisor por CUIT**: los datos fiscales del emisor (razon social, domicilio,
  condicion IVA, IIBB, inicio act., flag MiPyME) se guardan **en la DB por cada CUIT**
  y se editan desde la UI (Clientes -> Datos fiscales), en vez de un JSON estatico que
  obligue a redeployar. El PDF usa el encabezado del CUIT correcto. Fallback al emisor
  global por env. `GET/PUT /api/tenants/:cuit/emisor`.
- **Importar comprobante por QR** (`POST /api/comprobantes/importar`): decodifica el QR
  de ARCA, valida whitelist de emisores (`ARCANUM_EMISORES_PERMITIDOS`), dedup por CAE
  y **CONSTATA contra ARCA con WSCDC** (mejora sobre el dedup local: confirma que el
  comprobante es autentico). Se persiste con `origen='importado'`. UI en Comprobantes.

### Comparado con ArcanumPro
- Ellos: multi-emisor via emisores.json estatico (redeploy) + import por QR con dedup local.
- Nosotros: multi-emisor editable en DB + import con constatacion real en ARCA.

## [0.4.2] - 2026-07-08

### Corregido
- El **motor SOAP generico** ahora soporta SOAP 1.2: el passthrough
  `/api/ws/wsapoc/GetPublicacionAPOC` usa `<Credencial>` (namespace tempuri) en SOAP 1.2,
  igual que el modulo rico. Antes quedaba con el formato viejo (codigo 201). Verificado
  contra prod (codigo 0). SOAP 1.1 del resto de los servicios sin cambios (regresion OK).

## [0.4.1] - 2026-07-08

### Corregido
- **WSAPOC**: el request estaba mal formado (`<credencial>` en minuscula/sin namespace,
  SOAP 1.1), por lo que ARCA devolvia siempre codigo 201 "Object reference". Ahora usa
  `<tem:Credencial>` (namespace tempuri) en SOAP 1.2 y devuelve codigo 0 con los datos
  reales; parseo tolerante a namespaces. Verificado contra prod (201 -> 0).
  Gracias a francomeretta1-spec (PR #1). Se quitaron los console.log de diagnostico.

## [0.4.0] - 2026-07-04

### Agregado
- **WSFEXv1 (Factura E de exportacion)** promovido a modulo rico: `GET /api/wsfex/status`,
  `/ultimo-autorizado`, `/ultimo-id`, `/consultar`, y `POST /api/wsfex/comprobantes`
  (cliente del exterior, pais destino, moneda/cotizacion, incoterms, permisos, items[]).
  Persiste el comprobante (tipo 19) y lo integra al PDF/consulta. FEXDummy verificado
  contra prod OK.
- **WSMTXCA (factura con detalle)** promovido a modulo rico: `GET /api/wsmtxca/status`,
  `/ultimo-autorizado`, `/alicuotas`, `/consultar`, y `POST /api/wsmtxca/comprobantes`
  con **IVA por item** (arrayItems + arraySubtotalesIVA) y CondicionIVAReceptorId.
  dummy verificado contra prod OK; el envelope JAX-WS llega y ARCA responde el negocio.
- Presets de ambos en el Generador y rutas en OpenAPI.

### Nota
- La emision de WSFEX/WSMTXCA requiere asociar el certificado a esos servicios en el
  Administrador de Relaciones (boton "Como activar"). El plumbing (WSAA + envelope +
  parseo) esta verificado; la emision fiscal no se probo para no generar comprobantes reales.

## [0.3.17] - 2026-07-04

### Cambiado
- Gris de reposo de los campos a #eef0f3 (sutil pero visible sobre las tarjetas
  blancas). Verificado: input/select computan #eef0f3 (antes el bug los dejaba blancos).

## [0.3.16] - 2026-07-04

### Corregido
- El fondo gris de reposo no se aplicaba a los input/select: una regla base posterior
  (`input,select,textarea{background:var(--panel)}`) lo pisaba con blanco (y ademas
  mataba la flecha del select por usar el shorthand `background`). Se cambio a
  `background-color:var(--field-rest)`.
- El gris de reposo ahora es el tono del fondo (`var(--bg)`), mas suave; al enfocar
  sigue pasando al celeste. Se restauro la flecha de los `<select>`.

## [0.3.15] - 2026-07-04

### Cambiado
- El gris de reposo de los campos se hizo mas visible (#e4e6ea en claro,
  rgba blanco .08 en oscuro); antes era casi imperceptible sobre la tarjeta.

## [0.3.14] - 2026-07-04

### Cambiado
- Campos de formulario: por defecto en gris muy claro (`--field-rest`, con variante
  para modo oscuro) para diferenciarlos del fondo; al enfocarlos pasan al celeste
  (`--field-bg`) con el borde azul suave.

## [0.3.13] - 2026-07-04

### Cambiado
- Webhooks: los eventos ahora vienen **destildados** por defecto (el usuario elige
  cuales suscribir). Se valida que haya al menos uno seleccionado al crear.

## [0.3.12] - 2026-07-04

### Cambiado
- Webhooks: el multi-select nativo de Eventos (que se veia "todo pintado" porque las
  opciones venian todas seleccionadas) se reemplazo por una lista de checkboxes,
  consistente entre navegadores y sobre el fondo celeste.

## [0.3.11] - 2026-07-04

### Corregido
- Multi-select de Eventos (Webhooks): las opciones se veian blancas sobre el campo
  celeste. Ahora son transparentes (muestran el celeste) con las seleccionadas en azul.

## [0.3.10] - 2026-07-04

### Cambiado
- Todos los campos para completar (input, textarea, select) ahora tienen fondo
  celeste claro (`--field-bg`) con borde azul suave, para diferenciarlos del resto.
  Adaptado a modo claro y oscuro.

## [0.3.9] - 2026-07-04

### Corregido
- El `index.html` (que lleva todo el JS/CSS inline) ahora se sirve con
  `Cache-Control: no-cache, must-revalidate`, para que el navegador nunca quede con
  un bundle viejo cacheado tras un update (causaba UI rara/lenta hasta un hard-refresh).

### Performance (0.3.8)
- Feedback instantaneo al cambiar de vista: `go()` limpia y muestra "Cargando..." al
  instante en vez de dejar el contenido anterior hasta que responde el fetch.

## [0.3.7] - 2026-07-04

### Corregido
- **Contraste en hover:** el design system pintaba de azul el fondo de cualquier
  boton en hover pero no cambiaba el texto, dejando gris/oscuro sobre azul (visible
  en la barra de navegacion). Ahora el nav en hover va azul + texto blanco, y los
  botones secundarios usan un hover claro y legible.
- **Performance:** se quito el `backdrop-filter: blur(8px)` del header sticky, que
  forzaba repintado en cada scroll y hacia sentir la interfaz lenta/pesada.

## [0.3.6] - 2026-07-04

### Corregido
- Login: el toggle de mostrar/ocultar contrasena usaba clases sin estilo
  (`.pass-wrap`/`.pass-toggle`), por lo que el icono se veia como un circulo negro
  y se desacomodaba al clickear. Ahora usa `.pwwrap`/`.eye` (icono line, posicion
  fija dentro del campo), como el resto de los campos de clave de la app.

## [0.3.5] - 2026-07-04

### Corregido / Agregado
- **Moneda extranjera** en WSFEv1, ahora correcta de punta a punta:
  - `CanMisMonExt` (RG 5616) se envia cuando la moneda no es PES ('S'=paga en la
    misma moneda, 'N'=paga en pesos; via `canMisMonExt` o `pagaEnMonedaExtranjera`).
  - Validacion: `cotizacion` obligatoria y > 0 si la moneda no es PES.
  - QR: la moneda y la cotizacion se toman del comprobante real (antes `ctz` estaba
    fijo en 1 y la moneda no se leia; ambos bugs corregidos).
  - PDF: importes en la moneda emitida (DOL, etc.), con linea de cotizacion,
    equivalente en pesos y leyenda "Pagadero en la moneda de emision" (si CanMisMonExt=S).
  - Se persisten `cotizacion` y `canMisMonExt`.

## [0.3.4] - 2026-07-04

### Cambiado
- Isologo ARCA oficial (paths vectoriales reales) embebido en el PDF, en negro,
  reemplazando el wordmark tipografico. `public/arca-logo.svg` actualizado al vector real.

## [0.3.3] - 2026-07-04

### Agregado
- Isologo institucional de ARCA como asset vectorial (`public/arca-logo.svg`).
- PDF: el pie usa el wordmark ARCA en el gris institucional (#4d4d4d) con el tagline
  "Agencia de Recaudacion y Control Aduanero" en dos lineas, como el logo oficial.

## [0.3.2] - 2026-07-04

### Agregado
- PDF: **detalle de items linea por linea** (Codigo / Producto-Servicio / Cantidad /
  U. Medida / P. Unitario / % Bonif / Subtotal). Se pasan en `items` al emitir y se
  persisten; si no hay, se muestra una linea resumen.
- PDF: **caja "Regimen de Transparencia Fiscal al Consumidor (Ley 27.743)"** con IVA
  Contenido + Otros Impuestos Nacionales Indirectos, solo en Factura B a consumidor final.
- PDF: leyenda **"*147 Telefono gratuito - Defensa del Consumidor"**, **"Pag. 1/1"** y
  **wordmark ARCA** ("Agencia de Recaudacion y Control Aduanero" + "Comprobante Autorizado")
  en reemplazo del recuadro negro.

## [0.3.1] - 2026-07-04

### Cambiado
- PDF: los importes se muestran con `$` (no "PES"), con el simbolo separado del
  numero y alineado como en el layout oficial de ARCA. "ORIGINAL" centrado arriba
  y caja de letra reposicionada para calcar la representacion impresa vigente.

## [0.3.0] - 2026-07-04

### Agregado
- **Representacion impresa legal del comprobante (PDF renovado)**: datos del emisor
  (razon social, condicion IVA, domicilio, CUIT, IIBB, inicio de actividades),
  receptor con su **condicion frente al IVA**, discriminacion de IVA por alicuota
  (A/M) o total (B/C), periodo facturado (servicios), condicion de venta, leyendas
  ("A CONSUMIDOR FINAL" RG 5866, Ley 27.743), CAE + vencimiento, QR de ARCA y
  **codigo de barras Interleaved 2 of 5** (RG 1415). Datos del emisor por env
  (`ARCANUM_EMISOR_*`).
- **CondicionIVAReceptorId en WSFEv1** (RG 5616, obligatoria desde 2025): se envia
  en la emision y se persiste para el PDF. Parametro `condicionIvaReceptor`.
- **Regla RG 5866/2026**: en ventas a consumidor final por total >= $10.000.000 se
  exige identificar al comprador (DNI/CUIL/CDI); si falta, se rechaza con 422.
  Umbral configurable (`ARCANUM_UMBRAL_CF_ID`).
- **Sugerencia de comprobante** (`reglas-comprobante.js`): dada la condicion del
  emisor + la del receptor sugiere letra A/B/C y si discrimina IVA. Integrada en
  `/api/contribuyente` (campo `comprobanteSugerido`).

### Nota
- Inspirado en el fork open-source ArcanumPro (derivado de Arcanum, Apache-2.0):
  se reimplementaron el layout legal y el helper de reglas, adaptados a nuestra
  arquitectura (config por env, persistencia del desglose, integracion al semaforo).

## [0.2.5] - 2026-06-24

### Agregado
- **Vista consolidada del contribuyente** con semaforo de riesgo fiscal:
  `GET /api/contribuyente/:cuit?cuit=<representada>` combina Padron A5 + WSAPOC en
  una sola respuesta. Devuelve `semaforo` (VERDE/AMARILLO/ROJO), `fiscal`
  (tipoContribuyente, condicionIVA, tipoComprobante, estadoClave, domicilio) y `apoc`.
  Las dos consultas en paralelo; APOC es best-effort (si falla, no aborta el analisis).
  Preset en el Generador y ruta en OpenAPI. Verificado contra ARCA produccion.

## [0.2.4] - 2026-06-24

### Agregado
- **WSAPOC (base de apocrifos)**: nuevo servicio del catalogo + modulo rico.
  `GET /api/apoc/:cuit?cuit=<representada>` devuelve `{ esApocrifo, fechaCondicion, fechaPublicacion, codigo }`.
  Endpoint .NET (`eapoc-ws.afip.gob.ar`), namespace `tempuri.org`, credencial envuelta (`<credencial>`).
  Verificado contra ARCA produccion. Reusa el cache de TA (no pide token nuevo por consulta → anti-baneo).
- Nuevo `authStyle: 'apoc'` en el motor generico (sobre `<credencial>` con `CUITDelegado`).
- Preset de APOC en el Generador de codigo.

## [0.2.0] - 2026-06-24

### Agregado
- **e-Ventanilla** (modulo rico SOAP 1.2 + MTOM): listar/leer comunicaciones y descargar PDF adjuntos.
- **Switch de entorno homo/prod desde la UI** (admin), en caliente y persistido.
- **Importar par clave+certificado** existente desde la UI/API.
- **Verificar asociacion** del certificado por servicio (boton en la UI + `/api/services/:id/verificar`).
- **Emision por lote** (JSON o CSV): `POST /api/wsfev1/lote`.
- **Notificaciones por email** (SMTP) ademas de webhooks.
- **OIDC**: verificacion de la firma del id_token contra el JWKS.
- Menu hamburguesa (Acerca de + tema + entorno), ojitos en contrasenas, generador con presets de e-Ventanilla/padron A5.
- OpenAPI completo, ESLint, SECURITY.md, CONTRIBUTING.md, imagen base pinneada por digest, mas tests.

### Cambiado
- Token WSAA: sin renovacion proactiva (evita el rechazo "ya posee un TA valido" y el baneo); renovacion lazy + fallback al TA cacheado.
- Quitados padron A4/A10 (endpoints no verificados) con poda automatica.
- Timeout SOAP a 15s para errores rapidos.

## [0.1.0] - 2026-06-24

### Agregado

- Autenticacion WSAA con firma CMS/PKCS#7 **100% local** (node-forge). La clave
  privada nunca sale del contenedor ni pasa por terceros.
- Cache de Ticket de Acceso (Token + Sign) por CUIT + servicio, con lock para
  evitar logins concurrentes y respeto del `expirationTime` real.
- Multi-tenant por archivos: `data/certs/<CUIT>.crt` + `<CUIT>.key`.
- WSFEv1 (Factura Electronica nacional):
  - `POST /api/wsfev1/comprobantes` — emitir y obtener CAE (auto-numeracion).
  - `GET /api/wsfev1/ultimo-autorizado` — ultimo numero autorizado.
  - `GET /api/wsfev1/parametros/{nombre}` — catalogos (tipos, alicuotas, etc).
  - `GET /api/wsfev1/status` — FEDummy.
- Padron / Constancia: `GET /api/padron/{a13|a5}/{cuit}`.
- Diagnostico WSAA: `GET`/`DELETE /api/wsaa/{cuit}/{service}`.
- Auth por `X-API-Key` (se autogenera si no se define).
- OpenAPI 3.0 + pagina `/docs` (Redoc) para integrar con n8n.
- Docker + docker-compose, imagen sin root con healthcheck.

- Postgres con esquema completo, claves privadas cifradas (AES-256-GCM).
- Catalogo de 16 servicios editable en vivo por superadmin (motor generico +
  modulos ricos). Namespaces/endpoints verificados contra los WSDL reales.
- Ciclo de vida del certificado (genera CSR, carga el .crt con validacion).
- Auto-recuperacion de token + daemon (monitor, renovacion, alertas de vencimiento).
- Log de peticiones, idempotencia (anti doble-CAE), validacion previa de importes.
- NC/ND con comprobantes asociados, consulta/reimpresion, PDF con QR de ARCA,
  export CSV, webhooks firmados HMAC, metricas + endpoint Prometheus.
- Panel web completo (login con roles + API key + OIDC/Lockatus opcional).

### Verificado

- Motor generico contra ARCA homologacion real: wsfev1, wsfexv1, wsbfev1, wscdc
  y wsmtxca devuelven OK por sus dummy. Resto de servicios Java con namespace y
  auth correctos (su dummy requiere auth, asi que no se monitorean).

### Pendiente (roadmap)

- Verificacion del camino con firma usando un certificado de homologacion real.
- Promover WSFEX/MTXCA/agro de generico a modulos "ricos" con validaciones finas.
- Lotes (varios comprobantes por request) y CAEA.
