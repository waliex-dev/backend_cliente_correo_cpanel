# Backend Cliente de Correo

Un backend profesional de sincronización de correos con lazy loading estilo Gmail, gestión de adjuntos, actualizaciones en tiempo real, sistema de suscripciones y administración de usuarios.

## Características Principales

### Gestión de Correos
- **Sincronización IMAP** en tiempo real con modo IDLE
- **Lazy Loading** de contenido (bajo demanda)
- **Gestión de Adjuntos** con almacenamiento seguro
- **Múltiples Cuentas** por usuario
- **Organización por Carpetas** (INBOX, Sent, etc.)

### Sistema de Autenticación & Roles
- **JWT Authentication** con tokens seguros
- **Sistema de Roles**: USER y ADMIN
- **Middleware de Seguridad** para rutas protegidas
- **Validación de Permisos** por endpoint

### Sistema de Suscripciones
- **Planes**: FREEMIUM, EMPRENDEDOR, PRO
- **Estados**: ACTIVE, EXPIRED, SUSPENDED
- **Límites de Cuentas** por plan
- **Paywall Middleware** para control de acceso
- **Panel de Administración** para gestión

### Notificaciones Push
- **Firebase Cloud Messaging** (FCM)
- **Múltiples Dispositivos** por usuario
- **Payload Optimizado** para Flutter
- **Prevención de Duplicados**

### Sincronización en Tiempo Real
- **Socket.io** para actualizaciones instantáneas
- **Redis Adapter** para escalabilidad
- **Connection Pooling** IMAP (Singleton)
- **Reconexión Automática** con backoff exponencial

## Arquitectura

### Flujo de Sincronización de Correos
```
1. Inicio Automático del Servidor
   ├── Buscar cuentas activas en base de datos
   ├── Conectar a IMAP (Singleton por email)
   ├── Iniciar modo IDLE para detección en tiempo real
   └── Server inicia inmediatamente (non-blocking)

2. Detección de Nuevos Correos (Real-time)
   ├── Evento IMAP 'exists' → Nuevo correo detectado
   ├── Fetch con retry automático (3 intentos)
   ├── Validación de estructura (envelope + flags)
   ├── Prevención de duplicados (messageId)
   ├── Guardar metadatos en DB (lazy loading)
   ├── Socket.io emit → Actualización frontend
   └── FCM push → Notificación móvil

3. Lazy Loading de Contenido (Bajo demanda)
   ├── Request: GET /email/{id} o /email/{id}/full
   ├── Base de datos: Verificar si existe body
   ├── IMAP: Fetch completo si es necesario
   ├── Parse: Extraer body + adjuntos
   ├── Storage: Guardar body en DB, adjuntos en disco
   └── Respuesta: Contenido completo del email
```

### Sistema de Almacenamiento de Adjuntos
```
uploads/attachments/
├── {accountId}/
│   └── {YYYY-MM}/
│       └── {emailUid}/
│           ├── documento.pdf
│           └── imagen.jpg
```

**Características de Seguridad:**
- Protección contra path traversal
- Sanitización de nombres de archivo
- Creación recursiva de directorios
- Almacenamiento de rutas relativas en DB

### Sistema de Roles y Permisos
```
USER (Default):
├── Acceso a sus propios emails
├── Gestión de sus cuentas de email
├── Perfil y suscripción personal
└── Notificaciones push

ADMIN:
├── Todas las funciones de USER
├── Gestión de usuarios del sistema
├── Actualización de suscripciones
├── Estadísticas y reportes
└── Envío de notificaciones masivas
```

### Diseño de Base de Datos
- **User**: Autenticación + rol + suscripción
- **Email**: Metadatos + lazy loading de body
- **Attachment**: Tabla separada con referencias a archivos
- **DeviceToken**: Tokens FCM múltiples por usuario
- **EmailAccount**: Configuración IMAP/SMTP por usuario
- **Índices Compuestos**: `[accountId, uid]` para rendimiento

## Requisitos

- **Node.js**: 18+ 
- **MySQL**: 8.0+
- **Redis**: 6.0+ (para adaptador Socket.io)
- **Firebase**: Project con FCM habilitado
- **Entorno**: Windows/Linux/macOS

## Instalación

### 1. Clonar Repositorio
```bash
git clone <repository-url>
cd backend
```

### 2. Instalar Dependencias
```bash
npm install
```

### 3. Configuración de Entorno
```bash
cp .env.example .env
```

Edita `.env` con tu configuración:
```env
# Base de datos
DATABASE_URL="mysql://user:password@localhost:3308/email_client_db"

# JWT
JWT_SECRET="tu-super-secreto-jwt-key"
JWT_EXPIRES_IN="7d"

# Redis
REDIS_URL="redis://localhost:6379"

# Frontend
FRONTEND_URL="http://localhost:3000"

# Servidor
PORT=3001
NODE_ENV="development"

# Firebase Admin SDK (Notificaciones Push)
FIREBASE_PROJECT_ID="your-firebase-project-id"
FIREBASE_CLIENT_EMAIL="firebase-adminsdk-xxxxx@your-project.iam.gserviceaccount.com"
FIREBASE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n"

# Opcional: Ruta a archivo de credenciales Firebase
GOOGLE_APPLICATION_CREDENTIALS="./src/config/firebase-service-account.json"
```

### 4. Configuración de Base de Datos
```bash
# Generar Cliente Prisma
npx prisma generate

# Ejecutar Migraciones
npx prisma migrate dev

# (Opcional) Abrir Prisma Studio
npx prisma studio
```

## Endpoints de API

### Autenticación (`/api/auth`)
| Método | Endpoint | Descripción |
|--------|-----------|-------------|
| POST | `/register` | Registro de usuario |
| POST | `/login` | Login de usuario |
| POST | `/logout` | Logout de usuario |
| GET | `/me` | Obtener usuario actual |

### Cuentas de Email (`/api/account`)
| Método | Endpoint | Descripción |
|--------|-----------|-------------|
| GET | `/` | Listar cuentas de usuario |
| POST | `/` | Agregar nueva cuenta de email |
| PUT | `/:id` | Actualizar configuración de cuenta |
| DELETE | `/:id` | Eliminar cuenta |
| POST | `/test` | Probar conexión IMAP |
| POST | `/:id/sync` | Sincronización manual de emails |

### Emails (`/api/email`)
| Método | Endpoint | Descripción |
|--------|-----------|-------------|
| GET | `/` | Listar emails (paginado) |
| GET | `/:id` | Obtener email (lazy loading) |
| GET | `/:id/full` | Obtener email (fetch forzado) |
| POST | `/send` | Enviar nuevo email |
| PATCH | `/:id/read` | Marcar como leído/no leído |
| PATCH | `/:id/star` | Toggle estado estrella |
| DELETE | `/:id` | Soft delete email |

### Notificaciones Push (`/api/notifications`)
| Método | Endpoint | Descripción |
|--------|-----------|-------------|
| POST | `/token/add` | Agregar token de dispositivo |
| POST | `/token/remove` | Eliminar token de dispositivo |
| GET | `/tokens` | Listar tokens del usuario |
| POST | `/test` | Probar notificación push |

### Administración (`/api/admin`) 
| Método | Endpoint | Descripción |
|--------|-----------|-------------|
| GET | `/users` | Listar todos los usuarios |
| PATCH | `/users/:id/subscription` | Actualizar suscripción |
| GET | `/stats/users` | Estadísticas del sistema |
| POST | `/notifications/renewal` | Enviar notificaciones de renovación |

### Parámetros de Query
- `accountId`: Filtrar por cuenta de email
- `page`: Página de paginación (default: 1)
- `limit`: Items por página (default: 20)
- `folder`: Carpeta de email (default: INBOX)
- `unreadOnly`: Filtrar solo no leídos
- `sync`: Disparar sync rápido antes de respuesta

## Integración con Flutter

### Autenticación
```dart
// Login
final response = await http.post(
  Uri.parse('$baseUrl/api/auth/login'),
  headers: {'Content-Type': 'application/json'},
  body: jsonEncode({
    'email': email,
    'password': password,
  }),
);

final token = jsonDecode(response.body)['token'];
```

### Headers de Autenticación
```dart
headers: {
  'Authorization': 'Bearer $token',
  'Content-Type': 'application/json',
}
```

### Notificaciones Push (FCM)
```dart
// Configurar Firebase en Flutter
FirebaseMessaging.onMessage.listen((RemoteMessage message) {
  // Manejar notificación cuando app está en primer plano
  Navigator.pushNamed(
    context,
    '/email-detail',
    arguments: message.data['emailId'],
  );
});

// Configurar click_action para notificaciones en background
FirebaseMessaging.onMessageOpenedApp.listen((RemoteMessage message) {
  if (message.data['click_action'] == 'FLUTTER_NOTIFICATION_CLICK') {
    Navigator.pushNamed(
      context,
      '/email-detail',
      arguments: message.data['emailId'],
    );
  }
});
```

### Socket.io para Tiempo Real
```dart
import 'package:socket_io_client/socket_io_client.dart' as IO;

final socket = IO.io('$baseUrl', <String, dynamic>{
  'transports': ['websocket'],
});

// Escuchar nuevos emails
socket.on('new-email', (data) {
  final email = Email.fromJson(data);
  // Actualizar UI
});
```

### Payload de Notificación FCM
```json
{
  "notification": {
    "title": "Juan Pérez",
    "body": "Reunión confirmada mañana"
  },
  "data": {
    "emailId": "cmk123abc",
    "accountId": "cmk456def",
    "click_action": "FLUTTER_NOTIFICATION_CLICK"
  }
}
```

## Estructura del Proyecto

```
backend/
├── src/
│   ├── controllers/          # API handlers
│   │   ├── authController.ts
│   │   ├── emailController.ts
│   │   ├── accountController.ts
│   │   ├── notificationController.ts
│   │   └── adminController.ts    # Gestión de usuarios
│   ├── services/            # Lógica de negocio
│   │   ├── auth.ts
│   │   ├── imap.ts          # Singleton + connection pooling
│   │   ├── encryption.ts
│   │   ├── notificationService.ts
│   │   └── notificationScheduler.ts  # Scheduler de renovaciones
│   ├── utils/               # Utilidades
│   │   ├── encryption.ts
│   │   └── fileStorage.ts   # Gestión de adjuntos
│   ├── lib/                 # Instancias compartidas
│   │   └── prisma.ts        # Cliente de base de datos
│   ├── middlewares/         # Middleware Express
│   │   ├── errorHandler.ts
│   │   ├── paywall.ts       # Control de suscripciones
│   │   └── isAdmin.ts       # Validación de rol ADMIN
│   ├── routes/              # Rutas de API
│   │   ├── auth.ts
│   │   ├── email.ts
│   │   ├── account.ts
│   │   ├── notification.ts
│   │   └── admin.ts         # Rutas protegidas de admin
│   └── index.ts             # Entry point (non-blocking startup)
├── prisma/
│   ├── schema.prisma        # Schema con roles y suscripciones
│   └── migrations/          # Archivos de migración
├── uploads/                 # Almacenamiento de archivos
│   └── attachments/         # Adjuntos de emails
├── http/                    # Archivos de testing API
│   ├── auth.http
│   ├── emails.http
│   ├── email-accounts.http
│   ├── notifications.http
│   └── admin.http          # Pruebas de administración
├── scripts/                 # Scripts de utilidad
│   └── makeAdmin.ts         # Generar tokens de admin
├── .env.example             # Template de entorno
├── package.json
├── tsconfig.json
└── README.md
```

## Implementación de Lazy Loading

### Inicialización Automática del Servidor
- **Startup Non-Blocking**: Server inicia inmediatamente
- **IMAP Asíncrono**: Conexiones en paralelo con `Promise.allSettled`
- **Singleton Pattern**: Una conexión por email (no por cuenta)
- **Connection Pooling**: Reuso de conexiones IMAP
- **Logging Completo**: Proceso visible en consola

### Detección en Tiempo Real
- **Evento IMAP 'exists'**: Disparado por nuevos correos
- **Retry automático**: 3 intentos con backoff exponencial
- **Validación robusta**: Verificación de envelope y flags
- **Prevención de duplicados**: Check por messageId antes de guardar
- **Notificaciones push**: FCM automático para nuevos correos

### Rendimiento de Sync
- **Sync ligero**: Solo headers y flags
- **Procesamiento por lotes**: 50 emails por ciclo de sync
- **Reuse de conexiones**: Conexiones IMAP persistentes
- **Recuperación de errores**: Reconexión con exponential backoff

### Carga de Contenido
- **Fetch bajo demanda**: Bodies solo cuando se solicitan
- **Cache en base de datos**: Primer fetch almacena contenido
- **Streaming de adjuntos**: Almacenamiento directo a disco
- **Eficiencia de memoria**: Sin objetos grandes en memoria

## Características de Seguridad

- **JWT Authentication**: Tokens seguros basados en auth
- **Role-Based Access**: USER vs ADMIN permissions
- **Paywall Middleware**: Control de acceso por suscripción
- **Encriptación de Password**: Hashing con bcrypt
- **Sanitización de Paths**: Previene directory traversal
- **Rate Limiting**: Protección de endpoints de API
- **Configuración CORS**: Seguridad cross-origin
- **Notificaciones Push**: Firebase Admin SDK con tokens seguros

## Sistema de Suscripciones

### Planes Disponibles
| Plan | Características | Límite de Cuentas |
|------|----------------|-------------------|
| **FREEMIUM** | Básico | 1 cuenta |
| **EMPRENDEDOR** | Profesional | 3 cuentas |
| **PRO** | Ilimitado | ∞ cuentas |

### Estados de Suscripción
- **ACTIVE**: Acceso completo según plan
- **EXPIRED**: Acceso bloqueado (paywall activo)
- **SUSPENDED**: Suspensión administrativa

### Paywall Middleware
```typescript
// Middleware automático en rutas protegidas
app.use('/api/email', paywallMiddleware);  // Verifica suscripción
app.use('/api/account', paywallMiddleware); // Control de cuentas
```

### Gestión Administrativa
- **Panel Admin**: `/api/admin/users`
- **Actualización de Suscripciones**: PATCH `/api/admin/users/:id/subscription`
- **Estadísticas**: GET `/api/admin/stats/users`
- **Notificaciones de Renovación**: POST `/api/admin/notifications/renewal`

## Sistema de Notificaciones Push

### Características Principales
- **Múltiples Dispositivos**: Soporte para tablet + celular por usuario
- **Singleton Pattern**: Evita múltiples instancias de Firebase Admin SDK
- **Payload Profesional**: Estructura optimizada para Flutter con `click_action`
- **Prevención de Duplicados**: Cache de 30 segundos para evitar spam
- **Auto-limpieza**: Eliminación automática de tokens inválidos
- **Integración Asíncrona**: Notificaciones sin bloquear sync IMAP

### Flujo de Notificaciones
```
1. Nuevo Email → IMAP detecta
2. Guardar en DB → Socket.io emit
3. setImmediate → FCM push (async)
4. Payload → title (remitente) + body (asunto)
5. Data → emailId + accountId + click_action
6. Flutter → Recibe y abre email específico
```

### Configuración Firebase
```env
FIREBASE_PROJECT_ID="your-firebase-project-id"
FIREBASE_CLIENT_EMAIL="firebase-adminsdk-xxxxx@your-project.iam.gserviceaccount"
FIREBASE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n"
```

## Scripts de Desarrollo

| Script | Comando | Descripción |
|--------|---------|-------------|
| **Desarrollo** | `npm run dev` | Iniciar con hot reload |
| **Build** | `npm run build` | Compilar TypeScript |
| **Producción** | `npm start` | Ejecutar app compilada |
| **Prisma** | `npm run prisma:generate` | Generar cliente |
| **Prisma** | `npm run prisma:migrate` | Ejecutar migraciones |
| **Prisma** | `npm run prisma:studio` | Abrir GUI DB |

## Testing de API

### Archivos HTTP para Testing
```
http/
├── auth.http           # Pruebas de autenticación
├── emails.http         # Pruebas de emails
├── email-accounts.http # Pruebas de cuentas
├── notifications.http  # Pruebas de push
└── admin.http          # Pruebas de administración
```

### Ejemplo de Uso (VS Code REST Client)
```http
### Login
POST {{baseUrl}}/api/auth/login
Content-Type: application/json

{
  "email": "test@example.com",
  "password": "password123"
}

### Listar Emails
GET {{baseUrl}}/api/email?page=1&limit=20
Authorization: Bearer {{token}}
```

## Manejo de Errores

- **Errores IMAP**: Reconexión automática con backoff
- **Errores de Base de Datos**: Recuperación de pool de conexiones
- **Errores de File System**: Degradación graceful
- **Errores de Validación**: Respuestas estructuradas de error
- **Logging**: Tracking completo de errores
- **Paywall**: Respuestas claras de suscripción requerida

## Optimizaciones de Rendimiento

- **Índices de Base de Datos**: Índices compuestos para queries
- **Connection Pooling**: Conexiones MySQL optimizadas
- **Lazy Loading**: Tiempo de sync inicial reducido
- **Singleton IMAP**: Reuso de conexiones por email
- **Non-Blocking Startup**: Server inicia inmediatamente
- **Almacenamiento de Adjuntos**: Organización eficiente de file system
- **Gestión de Memoria**: Cleanup de buffers y garbage collection

## Despliegue en Producción

### Configuración de Entorno
```bash
NODE_ENV=production
PORT=3001
```

### Configuración de Base de Datos
- Connection pooling habilitado
- Query timeout configurado
- Error logging habilitado

### Gestión de Procesos
```bash
# Compilar aplicación
npm run build

# Iniciar servidor de producción
npm start

# O con PM2
pm2 start dist/index.js --name email-backend
```

## Contribuyendo

1. Seguir mejores prácticas de TypeScript
2. Mantener patrones de manejo de errores
3. Actualizar documentación para cambios
4. Probar migraciones de base de datos
5. Validar compatibilidad IMAP
6. **Respetar sistema de roles y permisos**
7. **Considerar impacto en paywall middleware**

## Licencia

Proyecto privado - Todos los derechos reservados.

---

## Para Desarrollo Flutter

### Checklist de Integración
- [ ] Configurar Firebase Cloud Messaging
- [ ] Implementar autenticación JWT
- [ ] Manejar roles de usuario (USER/ADMIN)
- [ ] Integrar Socket.io para tiempo real
- [ ] Implementar lazy loading de emails
- [ ] Gestionar notificaciones push con click_action
- [ ] Validar suscripción (paywall) en operaciones críticas
- [ ] Implementar gestión de múltiples cuentas de email

### Payload Esperado por Flutter
```json
{
  "notification": {
    "title": "Remitente",
    "body": "Asunto del email"
  },
  "data": {
    "emailId": "string",
    "accountId": "string", 
    "click_action": "FLUTTER_NOTIFICATION_CLICK"
  }
}
```

### Flujo de Autenticación
1. Login → Obtener token JWT
2. Guardar token localmente
3. Incluir `Authorization: Bearer $token` en todas las requests
4. Manejar expiración de tokens
5. Verificar rol del usuario para features de admin

### Manejo de Paywall
- Verificar estado de suscripción antes de operaciones críticas
- Mostrar UI de upgrade cuando sea necesario
- Implementar links a administración (si es ADMIN)