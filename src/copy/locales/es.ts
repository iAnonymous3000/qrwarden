import type { CopyDictionary } from "./en";

/**
 * Spanish copy. Typed against the English dictionary so a missing, renamed,
 * or re-typed key fails the build. Analyzer field labels, signal titles, and
 * synthesized field values translate through the fieldLabels, signalTitles,
 * and fieldValues tables below; signal DETAIL sentences are parametric and
 * intentionally remain English, marked lang="en" wherever they render.
 */
export const ES_COPY: CopyDictionary = Object.freeze({
  brand: "QRWarden",
  tagline: "Escanea. Inspecciona. Decide.",
  primaryMessage: "Inspecciona un código QR",
  privacyStatement:
    "Los escaneos se quedan en este navegador. La cámara y el selector de imágenes no suben tus fotos.",
  noReviewHeading: "Comprueba la dirección.",
  noReviewBody: "Compara el nombre completo del sitio con una dirección de confianza.",
  openingDisabledHeading: "Apertura desactivada.",
  userInfoBody:
    "El sitio va después de la @. QRWarden bloquea el enlace porque los datos de acceso antes de la @ pueden parecer otro sitio.",
  unavailableLinkBody: "QRWarden no puede comprobar la dirección completa. Consulta los detalles.",
  reviewHeading: "Revisa antes de abrir.",
  reviewBody: (count: number): string =>
    `${count} ${count === 1 ? "detalle" : "detalles"} para revisar`,
  loopbackNote: "Este enlace apunta al propio dispositivo. Podría acceder a un servicio que se ejecuta aquí.",
  reviewReasons: Object.freeze({
    "forbidden-authority-character": "El nombre del sitio o los datos de acceso contienen un carácter oculto o no permitido.",
    "malformed-web-url": "Parece un enlace web, pero QRWarden no pudo leer una dirección completa.",
    "incomplete-report": "Faltan datos en el informe. No puedes revisar el enlace completo.",
    "unverifiable-host-form": "QRWarden no pudo comprobar si el nombre incluye letras que se parecen entre sí.",
    "confusable-label": "Algunos caracteres se parecen a otras letras o números. Comprueba el nombre del sitio.",
    "mixed-scripts": "El nombre usa caracteres poco habituales o mezcla alfabetos. Comprueba cada parte.",
    "material-browser-rewrite": "El navegador cambiaría la dirección del código. Revisa la dirección completa antes de abrirla.",
    "hidden-character": "El código contiene caracteres que podrías no ver. Comprueba qué dirección se abriría.",
    "possible-sign-in": "El enlace podría iniciar una sesión. Continúa solo si tú lo solicitaste y reconoces el sitio.",
    "possible-device-link": "El enlace podría vincular otro dispositivo a una cuenta. Comprueba que tú lo solicitaste.",
    "link-shortener": "Este sitio acorta enlaces. El código no indica cuál será el destino final.",
    "embedded-address": "El enlace incluye otra dirección web. El primer sitio podría usarla para redirigirte.",
    "http": "El enlace usa HTTP. Alguien en la red podría leer o cambiar lo que recibes.",
    "local-or-special-destination": "La dirección está reservada para un uso especial o una red local. Comprueba por qué aparece aquí.",
    "ip-address": "El código muestra una dirección de red en lugar del nombre de un sitio. Comprueba que la reconoces.",
    "non-default-port": "El enlace usa un puerto poco habitual. Puede llevarte a otro servicio del mismo sitio.",
  }),
  inspectionNotes: Object.freeze({
    "wifi": "QRWarden no se conectará a esta red.",
    "contact": "QRWarden no añadirá este contacto ni abrirá sus enlaces.",
    "calendar": "QRWarden no añadirá el evento a tu calendario.",
    "email": "QRWarden no enviará correos ni abrirá otra aplicación.",
    "sms": "QRWarden no enviará ningún mensaje.",
    "telephone": "QRWarden no hará ninguna llamada.",
    "payment": "QRWarden no iniciará ningún pago. No se han verificado el destinatario ni el importe.",
    "geo": "QRWarden no abrirá mapas ni pedirá tu ubicación.",
    "otp": "Mantén estos datos en privado. Pueden permitir que otra persona genere códigos de acceso.",
    "dpp": "QRWarden no configurará un dispositivo ni se conectará a una red.",
    "custom-uri": "Puede ser una instrucción para otra aplicación. QRWarden no la ejecutará.",
  }),
  reviewNotice: "Verás la dirección completa antes de decidir.",
  inspectOnlyHeading: "Solo para consultar",
  inspectOnlyBody: "QRWarden solo muestra el contenido. Tú eliges qué copiar.",
  rawBytesHeading: "No se pudo confirmar la codificación.",
  rawBytesBody:
    "QRWarden no pudo leer estos bytes como texto con una codificación compatible. Puedes ver una muestra hexadecimal abajo.",
  emptyHeading: "Código QR vacío.",
  emptyBody: "Este código QR no contiene datos.",
  launchNotice: "Al abrir el enlace, se envía la dirección completa al navegador o a otra aplicación.",
  offlineLimitations: "QRWarden no ha comprobado el sitio, su propietario, su certificado ni sus posibles redirecciones.",
  openLink: "Abrir enlace",
  continueToLink: "Revisar enlace…",
  confirmHeading: "¿Abrir este enlace?",
  confirmBody: "Puede llevarte a otro sitio.",
  confirmFullUrlLabel: "Dirección completa",
  cancel: "Cancelar",
  scanAnother: "Volver a escanear",
  chooseImage: "Elegir una imagen",
  retryCamera: "Probar la cámara otra vez",
  resumeScanning: "Reanudar el escaneo",
  tryAnotherCode: "Probar otro código",
  revealWarning: "El contenido sensible puede ser visible para personas cercanas.",
  clipboardWarning:
    "Tu sistema operativo o portapapeles en la nube puede compartir el contenido copiado con otros dispositivos o aplicaciones.",
  copied: "Texto mostrado copiado.",
  summaryCopied: "Resumen con datos ocultos copiado.",
  copyFailed: "No se pudo copiar. Revisa el acceso al portapapeles e inténtalo de nuevo.",
  noQrHeading: "No se encontró ningún código QR.",
  noQrBody:
    "QRWarden no encontró un código QR en esta imagen. Prueba con una imagen más nítida, recorta más cerca del código y reduce los reflejos.",
  unsupportedCodeHeading: "Tipo de código no compatible.",
  unsupportedCodeBody:
    "Este es un formato de código que QRWarden no lee (por ejemplo, un código multiparte o no canónico).",
  tooManyHeading: "Demasiados códigos QR.",
  tooManyBody:
    "QRWarden encontró al menos nueve códigos QR. Recorta la imagen, acércate o escanea menos códigos a la vez.",
  chooseQrHeading: "Elige un código QR.",
  chooseQrBody: "Elige el número que corresponde al código. No se abrirá ningún enlace.",
  timeoutHeading: "Tardó demasiado.",
  timeoutBody:
    "La lectura de esta imagen agotó el tiempo. Prueba con una imagen más pequeña o más clara.",
  imageTooLargeHeading: "Imagen demasiado grande.",
  imageTooLargeBody:
    "Recorta el código dejando un borde libre o guarda una copia más pequeña. Los límites son 25 MB, 16 777 216 píxeles en total y 8192 píxeles por lado.",
  unsupportedImageHeading: "Tipo de imagen no compatible.",
  unsupportedImageBody:
    "Usa una captura de pantalla o exporta esta imagen como JPEG, PNG o WebP.",
  imageUnreadableHeading: "Imagen ilegible.",
  imageUnreadableBody:
    "Haz una captura del código o exporta otra imagen JPEG, PNG o WebP. Deja un borde libre alrededor del código.",
  chooseOneImageHeading: "Elige una sola imagen.",
  chooseOneImageBody: "Suelta una sola imagen JPEG, PNG o WebP a la vez.",
  shareBusyHeading: "Demasiadas imágenes compartidas.",
  shareBusyBody:
    "QRWarden ya está procesando cuatro imágenes compartidas. Vuelve a la aplicación desde la que compartiste e intenta compartir esta imagen de nuevo cuando terminen las anteriores.",
  shareMultipleFilesBody:
    "Se compartió más de una imagen. Vuelve a la aplicación desde la que compartiste y comparte una sola imagen JPEG, PNG o WebP a la vez.",
  shareTooLargeBody:
    "La imagen compartida supera los 25 MB. Vuelve a la aplicación desde la que compartiste y comparte una imagen más pequeña.",
  shareUnsupportedTypeBody:
    "El archivo compartido no es una imagen JPEG, PNG ni WebP. Vuelve a la aplicación desde la que compartiste y comparte una imagen compatible.",
  shareUnreadableBody:
    "QRWarden no pudo leer la imagen compartida. Vuelve a la aplicación desde la que compartiste y comparte otra imagen JPEG, PNG o WebP.",
  imageStoppedHeading: "La lectura de la imagen se detuvo.",
  imageStoppedBody:
    "La lectura se detuvo cuando QRWarden pasó a segundo plano. Vuelve a elegir la imagen para continuar.",
  readerStoppedHeading: "El lector se detuvo.",
  readerStoppedBody:
    "El lector de códigos se detuvo de forma inesperada. Vuelve al escáner e inténtalo de nuevo.",
  linkChangedHeading: "Se detuvo la apertura del enlace.",
  linkChangedBody:
    "QRWarden no pudo confirmar que esta acción siga correspondiendo al resultado que revisaste. Escanea el código otra vez.",
  preparingOfflineHeading: "Preparando el uso sin conexión.",
  preparingOfflineBody: "Puedes escanear mientras termina la preparación.",
  checkingVersionHeading: "Comprobando la versión de la aplicación.",
  checkingVersionBody: "El escaneo se pausa durante esta comprobación.",
  readyOfflineHeading: "Listo sin conexión.",
  readyOfflineBody: "Puedes escanear sin conexión a internet.",
  offlineIncompleteHeading: "Configuración sin conexión incompleta.",
  offlineIncompleteBody:
    "Pueden faltar archivos. Recarga con conexión para comprobarlos y vuelve a escanear.",
  updateReadyHeading: "Actualización lista.",
  updateReadyBody: "Instala la actualización cuando quieras recargar QRWarden.",
  updateFailedHeading: "Falló la actualización o la verificación.",
  updateFailedBody:
    "QRWarden no pudo terminar una actualización o verificar los archivos de la aplicación. Recarga con conexión si el escaneo sigue sin estar disponible.",
  reloadApp: "Recargar la aplicación",
  installUpdate: "Instalar actualización",
  updateBusyBody: "Termina o sal de esta pantalla y luego elige Instalar actualización.",
  updateStartingBody: "Iniciando la actualización…",
  updateUnavailableBody:
    "Esta actualización ya no está disponible. QRWarden volverá a comprobarlo cuando el escaneo y la revisión estén inactivos.",
  cameraUnavailableHeading: "Cámara no disponible.",
  cameraUnavailableBody:
    "El escaneo con cámara no está disponible aquí. Elige una imagen en su lugar.",
  cameraAccessHeading: "Se necesita acceso a la cámara.",
  cameraAccessBody: "Permite el uso de la cámara en los ajustes del sitio y vuelve a intentarlo. En iPhone o iPad, revisa también Ajustes → Privacidad y seguridad → Cámara. También puedes elegir una imagen.",
  braveIosCameraBody:
    "Brave detectado: iOS concede la cámara a la aplicación Brave en su conjunto. Abre Ajustes → Apps → Brave, permite la Cámara y vuelve a intentarlo.",
  noCameraHeading: "No se encontró ninguna cámara.",
  noCameraBody:
    "No hay ninguna cámara disponible en este dispositivo. Elige una imagen en su lugar.",
  cameraStartHeading: "La cámara no pudo iniciarse.",
  cameraStartBody:
    "La cámara no respondió o no pudo iniciarse. Comprueba el permiso de cámara, cierra otras aplicaciones de cámara, inténtalo de nuevo o elige una imagen.",
  cameraStoppedHeading: "La cámara se detuvo.",
  cameraStoppedBody:
    "La cámara se detuvo. Toca Reanudar el escaneo para iniciarla de nuevo.",
  cameraPausedHeading: "Cámara en pausa.",
  cameraPausedBody:
    "El escaneo se detuvo mientras QRWarden estaba en segundo plano. Toca Reanudar el escaneo para continuar.",
  lookingForCode: "Buscando un código…",
  startingCamera: "Iniciando la cámara…",
  torchUnavailableBody:
    "No se pudo cambiar el ajuste de la linterna. El escaneo sigue activo.",
  zoomUnavailableBody:
    "No se pudo cambiar el ajuste del zoom. El escaneo sigue activo.",
  switchUnavailableBody:
    "QRWarden no pudo cambiar de cámara. El escaneo continúa con la cámara anterior.",
  installIphoneHeading: "iPhone o iPad",
  installIphone:
    "Abre Compartir, elige Añadir a pantalla de inicio, deja activado Abrir como app web cuando aparezca y luego abre QRWarden desde su icono de la pantalla de inicio con conexión. Espera a ver Listo sin conexión antes de usarlo sin internet.",
  installMacHeading: "Safari en Mac",
  installMac:
    "En macOS Sonoma o posterior, elige Archivo > Añadir al Dock, abre QRWarden desde el Dock con conexión y espera a ver Listo sin conexión. Safari en versiones anteriores de macOS no puede instalar aplicaciones web; QRWarden funciona igualmente en esta pestaña.",
  installTestedHeading: "Instalar QRWarden",
  installTested: "Busca Instalar o Añadir a la pantalla de inicio en el menú del navegador. Si está disponible, instala QRWarden, ábrelo con conexión y espera a ver «Listo sin conexión». También puedes usar esta pestaña.",
  installUnavailableHeading: "Guía no disponible",
  installUnavailable:
    "No hay guía de instalación disponible para este navegador. Aun así puedes usar QRWarden en esta pestaña y prepararlo para el uso sin conexión.",
  installInstalledHeading: "Ya instalado",
  installInstalled:
    "Estás usando la aplicación QRWarden instalada en este dispositivo. No se necesitan pasos de instalación.",
  pasteHint: "Pega o arrastra una imagen aquí",
  signalNeedsReview: "Requiere revisión",
  signalContext: "Contexto",
  copyOriginal: "Copiar texto original",
  copyDisplayed: "Copiar texto mostrado",
  emptyField: "(vacío)",
  webSummaryNote: "Incluye el nombre del sitio y los detalles de la revisión. Oculta datos de acceso, segmentos de la ruta y valores de parámetros.",
  summaryNote: "Incluye el tipo de código y los detalles de la revisión. Los campos privados se omiten aunque los hayas mostrado.",
  imageTypes: "JPEG, PNG o WebP · Hasta 25 MB",
  openNotice: "Abre la dirección completa en el navegador o en otra aplicación.",
  versionFailed:
    "El escaneo está en pausa. Recarga con conexión para comprobar los archivos. Si el problema persiste, prueba con otro navegador.",
  awaitingCamera: "Permite el acceso a la cámara si se te solicita.",
  copyReportButton: "Copiar resumen con datos ocultos",
  reportTitle: "Resumen de QRWarden con datos ocultos",
  reportAddressSummary: "Resumen de la dirección con datos ocultos",
  reportBeforeAtHidden: "Se omitió el texto anterior a la arroba (@).",
  reportHiddenValue: "(oculto)",
  reportPathSegmentsHidden: (count: number): string =>
    `(${count} ${count === 1 ? "segmento oculto" : "segmentos ocultos"})`,
  reportUrlEntriesHidden: (count: number): string =>
    `(${count} ${count === 1 ? "entrada" : "entradas"}; nombres y valores ocultos)`,
  reportQueryHidden: "(consulta oculta)",
  reportFragmentHidden: "(fragmento oculto)",
  reportKindLabel: "Tipo",
  reportStatusLabel: "Estado",
  reportSignalsLabel: "Señales",
  reportTruncatedNote: "(valor truncado para mostrarlo)",
  limitationContentOnly:
    "El análisis usa solo el contenido incluido en el código QR.",
  limitationNoVisit:
    "QRWarden no visita el destino ni comprueba reputación, DNS, TLS, redirecciones, antigüedad del dominio ni el contenido de la página.",
  skipToContent: "Saltar al contenido",
  brandHomeLabel: "Inicio de QRWarden",
  navInfoLabel: "Información",
  navPrivacy: "Privacidad",
  navAbout: "Acerca de",
  themeToggleLabel: "Oscuro",
  themeToggleName: "Modo oscuro",
  themeToLight: "Cambiar a modo claro",
  themeToDark: "Cambiar a modo oscuro",
  heroCopy: "Mira qué contiene y a qué sitio te llevaría primero. Nada se abre automáticamente.",
  sourceCameraTitle: "Escanear con la cámara",
  sourceCameraBody: "Para un código que tienes delante",
  sourceImageTitle: "Elegir una imagen",
  sourceImageBody: "Usa una foto o captura de pantalla",
  readingHeading: "Leyendo la imagen…",
  readingBody: "La imagen se está decodificando en este dispositivo.",
  cameraEyebrow: "Escaneo con cámara",
  cameraHeading: "Mantén el código QR dentro del marco",
  videoPreviewLabel: "Vista previa de la cámara en vivo",
  cameraSelectLabel: "Cámara",
  cameraSelectedAutomatically: "Cámara seleccionada automáticamente",
  zoomLabel: "Zoom",
  torchOn: "Encender la linterna",
  torchOff: "Apagar la linterna",
  selectionEyebrow: "Varios códigos",
  selectionUnavailable: "No disponible",
  unsupportedCodeChip: "Código no compatible",
  positionUnavailable: "posición no disponible",
  positionLabels: Object.freeze({
    "center": "centro",
    "left": "izquierda",
    "right": "derecha",
    "top": "arriba",
    "bottom": "abajo",
    "top left": "arriba a la izquierda",
    "top right": "arriba a la derecha",
    "bottom left": "abajo a la izquierda",
    "bottom right": "abajo a la derecha",
  }),
  codePrefix: "Código",
  domainToCheck: "Dominio principal",
  unicodeSpelling: "También se escribe",
  hostToCheck: "Primer sitio",
  actualDestination: "Dirección con datos ocultos",
  redirectCaution: "No hemos visitado el sitio ni comprobado quién lo gestiona. Podría llevarte a otro sitio.",
  signalsHeading: "Detalles a tener en cuenta",
  revealEmbedded: "Mostrar hosts incluidos",
  maskEmbedded: "Ocultar hosts incluidos",
  embeddedPrivacy: "Estos nombres se omiten al copiar el resumen.",
  contentsHeading: "Contenido decodificado",
  limitsHeading: "Lo que aún no se sabe",
  sensitiveChip: "Sensible",
  reveal: "Mostrar",
  mask: "Ocultar",
  copyField: (label: string): string => `Copiar el texto mostrado de ${label}`,
  showField: (label: string): string => `Mostrar ${label}`,
  hideField: (label: string): string => `Ocultar ${label}`,
  omittedFromDisplay: (omitted: number, total?: number): string =>
    total === undefined
      ? `${omitted} ${omitted === 1 ? "omitido" : "omitidos"} de la vista.`
      : `${omitted} ${omitted === 1 ? "omitido" : "omitidos"} de la vista (${total} en total).`,
  partialField: (missing?: number): string => missing === undefined
    ? "No se puede copiar un campo incompleto."
    : `${missing === 1 ? "Se omitió 1 carácter" : `Se omitieron ${missing} caracteres`}. No se puede copiar este valor parcial.`,
  escapedField: "Los caracteres especiales se muestran y se copian como códigos.",
  lockedFieldDetails:
    "Detalles no disponibles mientras se comprueba la versión de la aplicación.",
  backToScanner: "Volver al escáner",
  backToReview: "Volver a la revisión",
  backToAbout: "Volver a la página Acerca de",
  privacyEyebrow: "Privacidad",
  privacyTitle: "Qué se queda en tu dispositivo",
  privacyNoLookupHeading: "Sin consultas al destino",
  privacyNoLookupBody:
    "QRWarden lee el código con datos incluidos en la aplicación. No visita el sitio ni comprueba su reputación. Incluso un nombre conocido puede llevar a engaño.",
  privacyShareHeading:
    "Compartir desde otra aplicación",
  privacyShareBody:
    "Para imágenes privadas, usa «Elegir una imagen» en QRWarden. El menú Compartir envía un archivo a la aplicación instalada mediante una solicitud web. El componente sin conexión la procesa en el dispositivo. Si falta, la solicitud podría llegar al servidor.",
  privacyNoHistoryHeading: "Sin historial de escaneos",
  privacyNoHistoryBody:
    "El escaneo actual se mantiene en la memoria. QRWarden no lo añade a ninguna URL, base de datos ni caché. El navegador puede guardar archivos de la aplicación, tu preferencia de tema y un número de versión temporal durante las actualizaciones.",
  privacyHostingHeading: "Tráfico de alojamiento de la aplicación",
  privacyHostingBody:
    "El navegador descarga archivos de la aplicación y busca actualizaciones, a veces en segundo plano. El proveedor de alojamiento puede ver tu dirección IP, datos del navegador, la hora y los nombres de los archivos. Estas solicitudes no incluyen el contenido de los escaneos.",
  privacyNetworkReports:
    "En qrwarden.pages.dev, tu navegador puede enviar a Cloudflare un informe de error de red cuando falla una solicitud. El informe puede incluir la URL solicitada. QRWarden nunca incluye el contenido de los escaneos en las URL.",
  privacyActionsHeading: "Acciones que tú controlas",
  privacyActionsBody:
    "Al abrir un enlace, la dirección completa pasa al navegador o a otra aplicación. El sitio puede recibir información sobre ti. El texto copiado se guarda en el portapapeles del sistema y puede sincronizarse con otros dispositivos.",
  aboutEyebrow: "Acerca de",
  aboutTitle: "Cómo funciona QRWarden",
  aboutLead:
    "QRWarden lee códigos en este dispositivo y explica qué ocurriría al abrir un enlace. No puede decirte si un sitio es seguro.",
  aboutFormats:
    "También puedes consultar códigos Micro QR, rMQR, Data Matrix y Aztec.",
  glossaryLink: "Qué significa cada señal de revisión",
  appearanceHeading: "Apariencia",
  appearanceFollowing: (theme: string): string =>
    `Siguiendo la apariencia ${theme === "dark" ? "oscura" : "clara"} de este dispositivo.`,
  appearanceUsing: (theme: string): string =>
    `Usando el modo ${theme === "dark" ? "oscuro" : "claro"} en este dispositivo.`,
  useDeviceSetting: "Usar el ajuste del dispositivo",
  usingDeviceSetting: "Usando el ajuste del dispositivo",
  technicalDetails: "Detalles técnicos y de versión",
  aboutReleaseLabel: "Versión de la aplicación",
  analyzerLabel: "Analizador",
  aboutPslSnapshotLabel: "Instantánea de la PSL",
  aboutIanaSnapshotLabel: "Instantánea de IANA",
  aboutUnicodeLabel: "Unicode",
  aboutCodeLicenseLabel: "Licencia del código propio",
  aboutDataLicensesLabel: "Licencias de los datos incluidos",
  aboutFingerprintLabel: "Huella de la clave de versión",
  aboutPublicKeyLabel: "Clave pública de versión",
  aboutDnsAnchorLabel: "Ancla de confianza DNS",
  aboutSourceLabel: "Código fuente",
  notConfiguredValue: "No configurado en esta compilación de desarrollo",
  aboutEnglishEvidenceNote:
    "Los detalles técnicos de las señales se muestran actualmente en inglés.",
  glossaryEyebrow: "Glosario de señales",
  glossaryTitle: "Qué significa cada señal",
  glossaryLead:
    "Las señales describen propiedades observables de un código decodificado. Son evidencia para sopesar, no un veredicto sobre el destino.",
  footerFacts: "Sin historial ni estadísticas de uso",
  footerLicense: "QRWarden · AGPL-3.0-or-later",
  titleCamera: "Escaneo con cámara",
  titleReading: "Leyendo la imagen",
  titleSelection: "Elige un código QR",
  titleResult: "Resultado de la inspección",
  titleError: "Problema de escaneo",
  titlePrivacy: "Privacidad",
  titleAbout: "Acerca de",
  titleGlossary: "Glosario de señales",
  fieldLabels: Object.freeze({
    "Action": "Acción",
    "Address": "Dirección",
    "Anonymous identity": "Identidad anónima",
    "Byte count": "Cantidad de bytes",
    "Calendar": "Calendario",
    "Complete bootstrap payload": "Carga útil completa de arranque",
    "Complete setup payload": "Carga útil completa de configuración",
    "Contact": "Contacto",
    "Coordinates": "Coordenadas",
    "Decoded content": "Contenido decodificado",
    "Description": "Descripción",
    "Destination category": "Categoría del destino",
    "Destination host": "Host de destino",
    "Email": "Correo electrónico",
    "Email BCC": "CCO del correo",
    "Email CC": "CC del correo",
    "Email body": "Cuerpo del correo",
    "Email recipient": "Destinatario del correo",
    "Email subject": "Asunto del correo",
    "Declared EAP method (not validated)": "Método EAP declarado (no validado)",
    "Ends": "Termina",
    "Event": "Evento",
    "Fragment": "Fragmento",
    "Fragment names": "Nombres del fragmento",
    "Hexadecimal preview": "Vista previa hexadecimal",
    "Declared hidden network (not validated)": "Red oculta declarada (no validada)",
    "Identity": "Identidad",
    "Location": "Ubicación",
    "Message body": "Cuerpo del mensaje",
    "Message recipient": "Destinatario del mensaje",
    "Name": "Nombre",
    "Name components": "Componentes del nombre",
    "Network name (SSID)": "Nombre de red (SSID)",
    "Note": "Nota",
    "OTP setup type": "Tipo de configuración OTP",
    "Organization": "Organización",
    "Original QR content": "Contenido original del código QR",
    "Password": "Contraseña",
    "Path": "Ruta",
    "Declared phase 2 method (not validated)":
      "Método de fase 2 declarado (no validado)",
    "Declared phase 2 method (legacy H, not validated)":
      "Método de fase 2 declarado (H heredado, no validado)",
    "Payment": "Pago",
    "Port": "Puerto",
    "Provisioning type": "Tipo de aprovisionamiento",
    "QR content": "Contenido del código QR",
    "Query names": "Nombres de la consulta",
    "Registrable domain": "Dominio registrable",
    "Declared security type (not validated)":
      "Tipo de seguridad declarado (no validado)",
    "Starts": "Comienza",
    "Structured format": "Formato estructurado",
    "Telephone": "Teléfono",
    "Telephone number": "Número de teléfono",
    "Text": "Texto",
    "Possible Japanese text (Shift JIS)": "Posible texto en japonés (Shift JIS)",
    "Title": "Cargo",
    "URI scheme": "Esquema de URI",
    "Unicode host": "Host Unicode",
  }),
  fieldValues: Object.freeze({
    "None": "Ninguno",
    "Present": "Presente",
    "Present (empty)": "Presente (vacío)",
    "Not present": "No presente",
    "Not available": "No disponible",
    "Unavailable": "No disponible",
    "Empty": "Vacío",
    "Not specified": "No especificado",
    "Yes": "Sí",
    "No": "No",
    "TOTP setup payload": "Carga útil de configuración TOTP",
    "HOTP setup payload": "Carga útil de configuración HOTP",
    "DPP bootstrap data (public key not validated)":
      "Datos de arranque DPP (clave pública no validada)",
    "vCard contact": "Contacto vCard",
    "MECARD contact": "Contacto MECARD",
    "Calendar entry": "Entrada de calendario",
    "Email details (inspect only)": "Datos de correo (solo inspección)",
    "Message details (inspect only)": "Datos de mensaje (solo inspección)",
    "Payment-related URI (payload not validated)":
      "URI relacionado con pagos (carga útil no validada)",
    "URI scheme recognized; payload not validated":
      "Esquema de URI reconocido; carga útil no validada",
    "URI scheme only (no payload)": "Solo esquema de URI (sin carga útil)",
    "Localhost": "Localhost",
    "Multicast DNS .local": "DNS multicast .local",
    "Home network home.arpa": "Red doméstica home.arpa",
  }),
  portValueEffective: (port: string): string => `${port} (efectivo)`,
  portValueExplicit: (port: string): string => `${port} (explícito)`,
  signalTitles: Object.freeze({
    "ISO-8859-1 assumed (no ECI marker)":
      "Codificación ISO-8859-1 asumida (sin marcador ECI)",
    "Internationalized domain name": "Nombre de dominio internacionalizado",
    "Trailing-dot host": "Host con punto final",
    "Unencrypted HTTP": "HTTP sin cifrar",
    "IP-address destination": "Destino con dirección IP",
    "Local or special-purpose destination": "Destino local o de propósito especial",
    "Non-default port": "Puerto no predeterminado",
    "Link-shortener destination": "Destino en acortador de enlaces",
    "Web address inside the code": "Dirección web dentro del código",
    "Possible sign-in request": "Posible solicitud de inicio de sesión",
    "Possible device link": "Posible vinculación de dispositivo",
    "Writing systems in the host": "Sistemas de escritura del host",
    "ASCII-like internationalized label": "Etiqueta internacionalizada similar a ASCII",
    "Hidden or control character": "Carácter oculto o de control",
    "Material browser rewrite": "Reescritura significativa del navegador",
    "Text before @ is not the destination": "El texto antes de @ no es el destino",
    "Forbidden character in the address authority":
      "Carácter prohibido en la autoridad de la dirección",
    "Web address cannot be opened": "La dirección web no puede abrirse",
    "Host form could not be checked": "No se pudo comprobar la forma del host",
    "Report is incomplete": "El informe está incompleto",
  }),
  kindLabels: Object.freeze({
    "web-url": "Enlace web",
    wifi: "Datos de Wi-Fi",
    otp: "Configuración de códigos de acceso",
    dpp: "Configuración del dispositivo (DPP)",
    contact: "Contacto",
    calendar: "Entrada de calendario",
    email: "Datos de correo",
    sms: "Datos de mensaje",
    telephone: "Número de teléfono",
    geo: "Ubicación",
    payment: "Datos de pago",
    "custom-uri": "Enlace de aplicación",
    gs1: "Datos GS1",
    "iso-15434": "Datos ISO/IEC 15434",
    empty: "Código QR vacío",
    text: "Texto",
    binary: "Bytes sin procesar",
  }),
  signalGlossary: Object.freeze({
    "assumed-iso-8859-1": {
      title: "Codificación ISO-8859-1 asumida (sin marcador ECI)",
      explanation:
        "El símbolo no declaró una codificación ECI y sus bytes no eran UTF-8 válidos, por lo que QRWarden los interpretó como ISO-8859-1. Esto describe cómo se interpretó el texto, no una codificación declarada por el símbolo.",
    },
    "idn-hostname": {
      title: "Nombre de dominio internacionalizado",
      explanation:
        "El destino usa caracteres más allá del ASCII simple. Eso es normal en muchos idiomas, así que QRWarden muestra las formas Unicode y ASCII; comprueba que el nombre que reconoces coincida con ambas.",
    },
    "trailing-dot-host": {
      title: "Host con punto final",
      explanation:
        "El host termina en un punto, la forma explícita de la raíz DNS. Los navegadores lo aceptan, pero los enlaces rara vez lo usan y algunos sitios tratan el nombre con punto como un origen distinto.",
    },
    http: {
      title: "HTTP sin cifrar",
      explanation:
        "La dirección usa http://, así que la conexión no está cifrada. Cualquiera en la ruta de red puede leer o modificar la página que recibirías.",
    },
    "ip-address": {
      title: "Destino con dirección IP",
      explanation:
        "El destino es una dirección de red numérica en lugar de un nombre de dominio. Los servicios públicos casi siempre comparten nombres, así que una dirección en bruto merece una mirada más atenta a dónde apunta realmente.",
    },
    "local-or-special-destination": {
      title: "Destino local o de propósito especial",
      explanation:
        "El host o la dirección pertenece a una categoría local o de propósito especial. Puede ser local, privada, de documentación, multidifusión, reservada o una excepción globalmente alcanzable; revisa la categoría mostrada arriba.",
    },
    "non-default-port": {
      title: "Puerto no predeterminado",
      explanation:
        "La dirección indica un puerto explícito en lugar del puerto web estándar. Puede ser legítimo, pero es inusual en enlaces destinados al público.",
    },
    "embedded-address": {
      title: "Dirección web dentro del código",
      explanation: "Una dirección en un mensaje, contacto, evento o enlace puede apuntar a otro sitio. QRWarden muestra hasta tres hosts posibles sin visitarlos.",
    },
    "possible-sign-in": {
      title: "Posible solicitud de inicio de sesión",
      explanation: "El inicio se parece a un enlace para entrar en Telegram. QRWarden no puede saber si es válido ni quién lo inició. Compruébalo en tu aplicación.",
    },
    "possible-device-link": {
      title: "Posible vinculación de dispositivo",
      explanation: "El inicio se parece a una solicitud de vinculación de Signal. Vincula solo dispositivos que controles desde tu aplicación.",
    },
    "link-shortener": {
      title: "Destino en acortador de enlaces",
      explanation:
        "El host es un servicio de acortamiento de enlaces, así que el destino real lo decide quien creó el enlace corto y permanece oculto hasta abrirlo. QRWarden no sigue redirecciones, por lo que no puede mostrarte adónde lleva.",
    },
    "mixed-scripts": {
      title: "Sistemas de escritura del host",
      explanation:
        "Los nombres en distintos idiomas pueden ser legítimos. Compara cada parte entre puntos con una dirección conocida. Letras parecidas pueden pertenecer a sistemas de escritura distintos.",
    },
    "confusable-label": {
      title: "Etiqueta internacionalizada similar a ASCII",
      explanation:
        "Parte del host está escrita con caracteres no ASCII que parecen un nombre ASCII corriente. Un nombre que se lee como una marca conocida puede ser un dominio completamente distinto.",
    },
    "hidden-character": {
      title: "Carácter oculto o de control",
      explanation:
        "El código contiene caracteres invisibles o de control fuera de la autoridad de la dirección. Los caracteres ocultos pueden hacer que el texto se lea distinto de cómo se comporta.",
    },
    "material-browser-rewrite": {
      title: "Reescritura significativa del navegador",
      explanation:
        "Un navegador reescribiría esta dirección de forma significativa al analizarla, así que lo que lees en el código no es exactamente lo que se abriría. QRWarden muestra el destino analizado que verificó.",
    },
    userinfo: {
      title: "El texto antes de @ no es el destino",
      explanation:
        "Todo lo que va antes del signo @ en una dirección web lo ignora el navegador al elegir el sitio. Los atacantes colocan ahí un nombre familiar para que la dirección se lea como un sitio de confianza.",
    },
    "forbidden-authority-character": {
      title: "Carácter prohibido en la autoridad de la dirección",
      explanation:
        "La parte de la dirección que decide el destino contiene caracteres que nunca son válidos ahí. QRWarden desactiva la apertura porque el destino no puede mostrarse con fidelidad.",
    },
    "malformed-web-url": {
      title: "La dirección web no puede abrirse",
      explanation:
        "El texto parece una dirección web pero no se analiza como una dirección HTTP o HTTPS completa y absoluta con un host, así que no hay ningún destino que abrir.",
    },
    "unverifiable-host-form": {
      title: "No se pudo comprobar la forma del host",
      explanation:
        "El navegador acepta este host, pero al menos una etiqueta incumple las reglas de nomenclatura que QRWarden fija, así que su forma internacional y las comprobaciones de parecido que dependen de ella no están disponibles. El host y el dominio registrable que se muestran provienen del propio análisis del navegador; la apertura sigue desactivada.",
    },
    "incomplete-report": {
      title: "El informe está incompleto",
      explanation:
        "El contenido era demasiado extenso para que QRWarden lo describiera por completo, así que falta al menos una fila en este informe. Trate el informe como evidencia parcial y no interprete las filas ausentes como hallazgos inexistentes.",
    },
  }),
});
