# Backend Cliente de Correo

Un backend profesional de sincronización de correos con lazy loading estilo Gmail, gestión de adjuntos y actualizaciones en tiempo real.

## Arquitectura

### Flujo de Sincronización de Correos
```
1. Inicio Automático del Servidor
   ├── Buscar cuentas activas en base de datos
   ├── Conectar a IMAP para cada cuenta
   └── Iniciar modo IDLE para detección en tiempo real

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

### Diseño de Base de Datos
- **Email**: Metadatos + campos de body con lazy loading
- **Attachment**: Tabla separada con referencias a archivos
- **DeviceToken**: Tokens FCM múltiples por usuario
- **Índice Compuesto**: `[accountId, uid]` para rendimiento
- **Relaciones**: FK proper con cascade delete

## Requisitos

- **Node.js**: 18+ 
- **MySQL**: 8.0+
- **Redis**: 6.0+ (para adaptador Socket.io)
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

## Comandos Prisma

| Comando | Descripción |
|---------|-------------|
| `npx prisma generate` | Generar cliente TypeScript |
| `npx prisma migrate dev` | Crear y aplicar nueva migración |
| `npx prisma migrate push` | Push cambios de schema a DB |
| `npx prisma studio` | Abrir GUI de base de datos |
| `npx prisma db seed` | Ejecutar script de seed |

**Comandos Rápidos:**
```bash
# Sincronizar DB con schema
npx prisma db push

# Listar procesos en puerto
netstat -ano | findstr :3001

# Matar proceso por PID
taskkill /F /PID 8288

# Generar migración
npx prisma migrate dev --name nombre_migracion

# Actualizar cliente Prisma
npx prisma generate

# Reiniciar TypeScript Server (VS Code)
Ctrl + Shift + P -> "TypeScript: Restart TS Server"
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

### Parámetros de Query
- `accountId`: Filtrar por cuenta de email
- `page`: Página de paginación (default: 1)
- `limit`: Items por página (default: 20)
- `folder`: Carpeta de email (default: INBOX)
- `unreadOnly`: Filtrar solo no leídos
- `sync`: Disparar sync rápido antes de respuesta

## Scripts de Desarrollo

| Script | Comando | Descripción |
|--------|---------|-------------|
| **Desarrollo** | `npm run dev` | Iniciar con hot reload |
| **Build** | `npm run build` | Compilar TypeScript |
| **Producción** | `npm start` | Ejecutar app compilada |
| **Prisma** | `npm run prisma:generate` | Generar cliente |
| **Prisma** | `npm run prisma:migrate` | Ejecutar migraciones |
| **Prisma** | `npm run prisma:studio` | Abrir GUI DB |

## Estructura del Proyecto

```
backend/
├── src/
│   ├── controllers/          # API handlers
│   │   ├── authController.ts
│   │   ├── emailController.ts
│   │   ├── accountController.ts
│   │   └── notificationController.ts
│   ├── services/            # Lógica de negocio
│   │   ├── auth.ts
│   │   ├── imap.ts          # Sincronización IMAP
│   │   ├── encryption.ts
│   │   └── notificationService.ts
│   ├── utils/               # Utilidades
│   │   ├── encryption.ts
│   │   └── fileStorage.ts   # Gestión de adjuntos
│   ├── lib/                 # Instancias compartidas
│   │   └── prisma.ts        # Cliente de base de datos
│   ├── middlewares/         # Middleware Express
│   │   └── errorHandler.ts
│   ├── routes/              # Rutas de API
│   │   ├── auth.ts
│   │   ├── email.ts
│   │   ├── account.ts
│   │   └── notification.ts
│   └── index.ts             # Entry point de aplicación
├── prisma/
│   ├── schema.prisma        # Schema de base de datos
│   └── migrations/          # Archivos de migración
├── uploads/                 # Almacenamiento de archivos
│   └── attachments/         # Adjuntos de emails
├── http/                    # Archivos de testing API
│   ├── auth.http
│   ├── emails.http
│   ├── email-accounts.http
│   └── notifications.http
├── .env.example             # Template de entorno
├── package.json
├── tsconfig.json
└── README.md
```

## Implementación de Lazy Loading

### Inicialización Automática del Servidor
- **Auto-conexión IMAP**: Al iniciar servidor, busca todas las cuentas activas
- **Modo IDLE**: Inicia detección en tiempo real para cada cuenta
- **Manejo de errores**: Si una cuenta falla, continúa con las demás
- **Logging completo**: Proceso visible en consola

### Detección en Tiempo Real
- **Evento IMAP 'exists'**: Disparado por nuevos correos
- **Retry automático**: 3 intentos con backoff exponencial (1s, 2s, 3s)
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

- **Autenticación JWT**: Tokens seguros basados en auth
- **Encriptación de Password**: Hashing con bcrypt
- **Sanitización de Paths**: Previene directory traversal
- **Validación de Input**: Sanitización de parámetros de request
- **Rate Limiting**: Protección de endpoints de API
- **Configuración CORS**: Seguridad cross-origin
- **Notificaciones Push**: Firebase Admin SDK con tokens seguros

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
FIREBASE_CLIENT_EMAIL="firebase-adminsdk-xxxxx@your-project.iam.gserviceaccount.com"
FIREBASE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n"
```

## Manejo de Errores

- **Errores IMAP**: Reconexión automática con backoff
- **Errores de Base de Datos**: Recuperación de pool de conexiones
- **Errores de File System**: Degradación graceful
- **Errores de Validación**: Respuestas estructuradas de error
- **Logging**: Tracking completo de errores

## Optimizaciones de Rendimiento

- **Índices de Base de Datos**: Índices compuestos para queries
- **Connection Pooling**: Conexiones MySQL optimizadas
- **Lazy Loading**: Tiempo de sync inicial reducido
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

## Licencia

Proyecto privado - Todos los derechos reservados.