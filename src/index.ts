import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { createClient } from 'redis';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import rateLimit from 'express-rate-limit';
import dotenv from 'dotenv';
import * as path from 'path';

import { errorHandler } from './middlewares/errorHandler';
import { authRoutes } from './routes/auth';
import { emailRoutes } from './routes/email';
import { accountRoutes } from './routes/account';
import { notificationRoutes } from './routes/notification';
import adminRoutes from './routes/admin';
import { FileStorageService } from './utils/fileStorage';
import { ImapService } from './services/imap';
import { prisma } from './lib/prisma';
import './services/notificationScheduler';

dotenv.config();

const app = express();
const server = createServer(app);

// Initialize ImapService instance
const imapService = ImapService.getInstance();

// Redis setup for Socket.io adapter
const pubClient = createClient({ url: process.env.REDIS_URL || 'redis://localhost:6379' });
const subClient = pubClient.duplicate();

// Add error handlers to prevent process crash
pubClient.on('error', (err) => {
  console.error('Redis PubClient Error:', err);
  // Don't crash the process, just log the error
});

subClient.on('error', (err) => {
  console.error('Redis SubClient Error:', err);
  // Don't crash the process, just log the error
});

// Add connection handlers for debugging
pubClient.on('connect', () => {
  console.log('Redis PubClient connected');
});

subClient.on('connect', () => {
  console.log('Redis SubClient connected');
});

pubClient.on('ready', () => {
  console.log('Redis PubClient ready');
});

subClient.on('ready', () => {
  console.log('Redis SubClient ready');
});

const io = new Server(server, {
  cors: {
    origin: process.env.FRONTEND_URL || 'http://localhost:3000',
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    credentials: true
  },
  pingTimeout: 60000
});

// Middleware
app.use(helmet());
app.use(compression());
app.use(cors({
  origin: process.env.FRONTEND_URL || 'http://localhost:3000',
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  credentials: true
}));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Rate limiting
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100, // Limit each IP to 100 requests per windowMs
  message: 'Too many requests from this IP, please try again later.'
});
app.use('/api/', limiter);

// Health check endpoint
app.get('/health', (req, res) => {
  res.status(200).json({ status: 'OK', timestamp: new Date().toISOString() });
});

// Static file serving for attachments
app.use('/uploads', express.static(path.join(process.cwd(), 'uploads')));

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/email', emailRoutes);
app.use('/api/account', accountRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/admin', adminRoutes);

// Socket.io connection handling
io.adapter(createAdapter(pubClient, subClient));

io.on('connection', (socket) => {
  console.log(`Client connected: ${socket.id}`);

  socket.on('join-user-room', (userId: string) => {
    socket.join(`user-${userId}`);
    console.log(`User ${userId} joined room`);
  });

  socket.on('join_account_room', (data: any) => {
    const idToJoin = typeof data === 'string' ? data : data.accountId;
    const roomName = `account_${idToJoin}`;
    socket.join(roomName);
    
    // Enhanced logging for debugging
    console.log(`DEBUG: Usuario ${data?.userId || 'unknown'} unido a sala: account_${idToJoin}`);
    console.log(`Socket ${socket.id} uniéndose a sala ${roomName}`);
    console.log(`Sala final generada: account_${idToJoin}`);
    console.log(`Data recibida:`, JSON.stringify(data));
    console.log(`Usuarios en sala ${roomName}:`, io.sockets.adapter.rooms.get(roomName)?.size || 0);
  });

  socket.on('disconnect', () => {
    console.log(`Client disconnected: ${socket.id}`);
  });
});

// Error handling middleware
app.use(errorHandler);

// Start server
const PORT = process.env.PORT || 3001;
const HOST = process.env.HOST || '0.0.0.0';

async function startServer() {
  try {
    // Initialize uploads directory
    await FileStorageService.initializeUploads();
    console.log('Uploads directory initialized');

    // Try to connect to Redis (optional for development)
    try {
      await pubClient.connect();
      await subClient.connect();
      console.log('✅ Connected to Redis');
    } catch (redisError: any) {
      console.warn('⚠️ Redis connection failed, continuing without Redis:', redisError?.message || redisError);
      console.warn('⚠️ Socket.io will work in single-server mode only');
      
      // Continue without Redis adapter
      io.adapter(createAdapter(null, null));
    }

    // Start server immediately
    server.listen(Number(PORT), HOST, () => {
      console.log(`Server running on ${HOST}:${PORT}`);
      console.log(`Environment: ${process.env.NODE_ENV || 'development'}`);
      console.log(`CORS enabled for: ${process.env.FRONTEND_URL || 'http://localhost:3000'}`);
      console.log(`Redis status: ${pubClient.isOpen ? 'Connected' : 'Disconnected (single-server mode)'}`);
    });
  } catch (error) {
    console.error('❌ Failed to start server:', error);
    process.exit(1);
  }
}

async function initializeImapConnections() {
  try {
    console.log('🔄 Initializing IMAP connections for all active accounts...');
    
    // Get all active email accounts from database
    const emailAccounts = await prisma.emailAccount.findMany({
      where: {
        isActive: true
      },
      select: {
        id: true,
        email: true,
        imapHost: true,
        imapPort: true,
        imapSecure: true,
        emailUser: true,
        emailPass: true,
        userId: true
      }
    });

    console.log(`📧 Found ${emailAccounts.length} active email accounts`);

    // Group accounts by email to avoid duplicates
    const uniqueAccounts = new Map<string, typeof emailAccounts[0]>();
    emailAccounts.forEach(account => {
      if (!uniqueAccounts.has(account.email)) {
        uniqueAccounts.set(account.email, account);
      } else {
        console.log(`🔄 Skipping duplicate account: ${account.email}`);
      }
    });

    console.log(`📧 Processing ${uniqueAccounts.size} unique email accounts`);

    // Connect to each unique account and start IDLE mode using Promise.allSettled for non-blocking startup
    const connectionPromises = Array.from(uniqueAccounts.values()).map(async (account) => {
      try {
        console.log(`🔌 Connecting to IMAP for account: ${account.email}`);
        
        // Connect to IMAP
        await imapService.connectAccount(account);
        
        // Start IDLE mode for real-time notifications
        await imapService.startIdleMode(account);
        
        console.log(`✅ IMAP connection and IDLE mode started for: ${account.email}`);
      } catch (error) {
        console.error(`❌ Failed to connect to IMAP for ${account.email}:`, error);
        // Continue with other accounts even if one fails
      }
    });

    // Wait for all connections to settle (either resolve or reject)
    await Promise.allSettled(connectionPromises);

    console.log('🎯 IMAP initialization completed');
  } catch (error) {
    console.error('❌ Error initializing IMAP connections:', error);
  }
}

// Graceful shutdown
process.on('SIGTERM', async () => {
  console.log('SIGTERM received, shutting down gracefully');
  server.close(async () => {
    await pubClient.quit();
    await subClient.quit();
    process.exit(0);
  });
});

process.on('SIGINT', async () => {
  console.log('SIGINT received, shutting down gracefully');
  server.close(async () => {
    await pubClient.quit();
    await subClient.quit();
    process.exit(0);
  });
});

startServer();

export { io };
