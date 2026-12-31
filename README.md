# Asistencia ZKTeco

> Version actual: almacenamiento SQLite por biometrico. Consultar [START-HERE.md](START-HERE.md) para instalacion y [SQL-STORAGE.md](SQL-STORAGE.md) para migracion y respaldos. Las secciones siguientes describen el funcionamiento original del lector.

Respaldos cifrados de usuarios y huellas: [BIOMETRIC-BACKUP.md](BIOMETRIC-BACKUP.md).
Registro de huellas para administradores y operadores: [ENROLLMENT.md](ENROLLMENT.md).
Edicion de nombre y eliminacion de colaboradores por equipo asignado: [DEVICE-USERS.md](DEVICE-USERS.md).

Horarios de reportes por grupos de colaboradores: [REPORT-SCHEDULES.md](REPORT-SCHEDULES.md).

Instalacion como aplicacion PWA y politica de cache: [PWA.md](PWA.md).

Proyecto React + Node para leer usuarios y eventos de asistencia de lectores ZKTeco compatibles con el protocolo local ZK, incluyendo WL20/EWL20 cuando el equipo permite conexion PC por Wi-Fi/red.

## Requisitos

- Node.js 20 o superior.
- Acceso de red desde la computadora del backend hacia el biometrico.
- Equipo ZKTeco conectado a la misma red o VPN.
- Puerto ZK local habilitado, normalmente `4370`.
- En el equipo, validar que la conexion PC/red este activa. Si el equipo solo esta en modo USB, app movil o ADMS, este flujo no aplica hasta implementar ese adaptador.

## Configuracion

Los dispositivos se administran desde la app y se guardan en `server/data/devices.db`. Cada dispositivo puede definir:

```json
{
  "name": "Entrada Principal",
  "model": "WL20/EWL20",
  "protocol": "zk",
  "ip": "192.168.1.201",
  "port": 4370,
  "timeout": 15000,
  "inport": 4000
}
```

Desde el 1 de enero de 2027 tambien se aplican, por dispositivo, las reglas configurables de desayuno y almuerzo. Las marcaciones anteriores conservan el calculo historico. Ejemplo:

```json
{
  "breakRulesEffectiveFrom": "2027-01-01",
  "duplicateWindowMinutes": 2,
  "breakRules": [
    { "id": "desayuno", "name": "Desayuno", "enabled": true, "windowStart": "09:30", "windowEnd": "11:00", "allowedMinutes": 30 },
    { "id": "almuerzo", "name": "Almuerzo", "enabled": true, "windowStart": "13:00", "windowEnd": "15:30", "allowedMinutes": 30 }
  ]
}
```

El exceso se calcula por descanso como `duracion real - minutos permitidos`.
Solo se registra cuando alcanza 10 minutos completos; entonces se cuenta todo
el exceso, sin redondear ni acumular fracciones o margenes entre descansos.
Con 30 minutos permitidos, hasta `39:59` no hay exceso, `40:00` y `40:59`
registran 10 minutos, y `41:00` registra 11 minutos. La duracion real sigue
visible aunque no alcance el umbral. No se convierte automaticamente en horas
extra. Las checadas originales no se eliminan; los PDF de periodos anteriores al
1 de enero de 2027 conservan su formato y calculo actuales.

En el flujo nuevo, el almuerzo no aplica los sabados: no se exige salida ni regreso,
no produce excesos ni jornadas incompletas y aparece como `No aplica` en la columna
Almuerzo de la tabla principal del PDF, sin anexos. El desayuno y el horario de
salida sabatino conservan sus reglas. Las checadas se mantienen sin cambios.

En el PDF detallado, las columnas Desayuno y Almuerzo muestran la salida y el
regreso del descanso, junto con su duracion. Una marca faltante se muestra como
`-`; no se inventan horarios. La columna `Desc. extra` se omite tanto del detalle
como del resumen general, sin cambiar los calculos ni las incidencias.

Tambien puedes copiar `.env.example` a `.env` para definir un dispositivo base si la base local no existe:

```env
ZKTECO_NAME=Entrada Principal
ZKTECO_MODEL=WL20/EWL20
ZKTECO_PROTOCOL=zk
ZKTECO_IP=192.168.1.201
ZKTECO_PORT=4370
ZKTECO_TIMEOUT=15000
ZKTECO_INPORT=4000
API_PORT=5174
```

## Uso

```bash
npm install
npm run dev
```

Frontend:

```text
http://127.0.0.1:5173
```

API:

```text
http://127.0.0.1:5174
```

## Diagnostico del EWL20/WL20

1. Conecta el equipo al Wi-Fi.
2. Revisa la IP asignada en el menu de red del lector.
3. Agrega el dispositivo en la app con modelo `WL20/EWL20`, protocolo `ZK local TCP/UDP`, puerto `4370`, timeout `15000` e inport `4000`.
4. Usa el boton de prueba de conexion en el centro de dispositivos.
5. Para WL20/EWL20 la app inicia captura en vivo automaticamente al seleccionar el equipo. Esto no cambia configuracion del dispositivo; solo mantiene una conexion de lectura para guardar nuevas marcaciones.

Endpoints utiles:

```text
GET /api/device/diagnostics?deviceId=dev-id
GET /api/device/realtime/status?deviceId=dev-id
POST /api/device/realtime/start?deviceId=dev-id
POST /api/device/realtime/stop?deviceId=dev-id
GET /api/device/status?deviceId=dev-id
GET /api/events?deviceId=dev-id
POST /api/events/import?deviceId=dev-id
```

Si el equipo responde usuarios pero `events: 0`, el historico no esta siendo expuesto por el comando ZK local. En ese caso hay dos rutas sin modificar configuracion del dispositivo:

- Captura en vivo: guarda marcaciones nuevas mientras el servidor este encendido.
- Importar ATTLOG: carga un TXT/CSV exportado del equipo o USB para recuperar historico.

## Reporte PDF

La app genera reportes por rango de fecha con:

- Eventos de asistencia.
- Primera y ultima marcacion del dia.
- Horario laboral por dispositivo.
- Tolerancia de retardo.
- Horas trabajadas, retardos, salidas tempranas y horas extra.

Si hay una sola marcacion en un dia, el registro aparece como `Incompleto`.
