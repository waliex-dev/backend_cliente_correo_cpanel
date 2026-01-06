import { ImapFlow } from 'imapflow';
import { EncryptionService } from '../utils/encryption';
import { PrismaClient } from '@prisma/client';
import { io } from '../index';
import { simpleParser } from 'mailparser';
import { FileStorageService } from '../utils/fileStorage';
import { notificationService } from './notificationService';

import { prisma } from '../lib/prisma'; // Importa el cliente único

export interface EmailAccount {
  id: string;
  email: string;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  emailUser: string;
  emailPass: string;
  userId: string;
}

export class ImapService {
  private prisma = prisma;
  private connections: Map<string, ImapFlow> = new Map(); // Key: email address
  private reconnectTimers: Map<string, NodeJS.Timeout> = new Map(); // Key: email address
  private maxReconnectAttempts = 5;
  private reconnectDelay = 5000; // 5 seconds
  private static instance: ImapService;

  // Singleton pattern
  static getInstance(): ImapService {
    if (!ImapService.instance) {
      ImapService.instance = new ImapService();
    }
    return ImapService.instance;
  }

  constructor() {
    if (ImapService.instance) {
      return ImapService.instance;
    }
    //this.prisma = new PrismaClient();
  }

  async connectAccount(account: EmailAccount): Promise<ImapFlow> {
    try {
      // Check if connection already exists for this email
      const existingConnection = this.connections.get(account.email);
      if (existingConnection) {
        console.log(`🔄 Reusing existing IMAP connection for: ${account.email}`);
        return existingConnection;
      }
      
      const decryptedPassword = EncryptionService.decrypt(account.emailPass);

      const client = new ImapFlow({
        host: account.imapHost,
        port: account.imapPort,
        secure: account.imapSecure,
        auth: {
          user: account.emailUser,
          pass: decryptedPassword
        },
        logger: false
      });

      // Set up error handlers before connecting
      client.on('error', (error: any) => {
        console.error(`IMAP error for account ${account.email}:`, error);
        this.handleConnectionError(account, error instanceof Error ? error : new Error(String(error)));
      });

      client.on('close', () => {
        console.log(`IMAP connection closed for account: ${account.email}`);
        this.connections.delete(account.email); // Remove by email key
        this.scheduleReconnect(account);
      });

      await client.connect();

      // Store connection with email as key
      this.connections.set(account.email, client);

      client.on('exists', (data) => {
        this.handleNewEmail(account, data);
      });

      client.on('expunge', (data) => {
        this.handleEmailDeleted(account, data);
      });

      await client.mailboxOpen('INBOX');

      console.log(`✅ Connected to IMAP for account: ${account.email}`);
      return client;
    } catch (error) {
      console.error(`❌ Failed to connect to IMAP for ${account.email}:`, error);
      this.handleConnectionError(account, error instanceof Error ? error : new Error(String(error)));
      throw error;
    }
  }

  async disconnectAccount(accountEmail: string): Promise<void> {
    // Clear any pending reconnect timer
    const reconnectTimer = this.reconnectTimers.get(accountEmail);
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      this.reconnectTimers.delete(accountEmail);
    }

    const client = this.connections.get(accountEmail);
    if (client) {
      try {
        await client.logout();
        this.connections.delete(accountEmail);
        console.log(`🔌 Disconnected from IMAP for account: ${accountEmail}`);
      } catch (error) {
        console.error(`Error disconnecting from IMAP:`, error);
        // Force remove connection even if logout fails
        this.connections.delete(accountEmail);
      }
    }
  }

  async startIdleMode(account: EmailAccount): Promise<void> {
    const client = this.connections.get(account.email); // Use email as key
    if (!client) {
      throw new Error('IMAP client not connected');
    }

    try {
      await client.idle();
      console.log(`IDLE mode started for account: ${account.email}`);
    } catch (error) {
      console.error(`Failed to start IDLE mode:`, error);
      throw error;
    }
  }

  private async handleNewEmail(account: EmailAccount, data: any): Promise<void> {
    try {
      const client = this.connections.get(account.email); // Use email as key
      if (!client) return;

      console.log('🔍 Debug message structure:', JSON.stringify(data));

      // The 'exists' event gives us the total count, but we need the UID of the new message
      // The new message will be at position 'count' (the latest message)
      const newMessageUid = data.count; // The new message UID is the current total count
      
      // Fetch the actual new message using its UID
      let message;
      let retryCount = 0;
      const maxRetries = 3;
      
      while (!message && retryCount < maxRetries) {
        try {
          console.log(`📧 Fetching message UID: ${newMessageUid}, attempt: ${retryCount + 1}`);
          message = await client.fetchOne(newMessageUid, { uid: true, flags: true, envelope: true, source: true });
          
          if (!message || !(message as any).envelope || !(message as any).flags) {
            throw new Error(`Invalid message structure: missing envelope or flags`);
          }
          
          break; // Success, exit retry loop
        } catch (fetchError) {
          console.warn(`⚠️ Fetch attempt ${retryCount + 1} failed:`, fetchError);
          retryCount++;
          
          if (retryCount < maxRetries) {
            // Wait before retry
            await new Promise(resolve => setTimeout(resolve, retryCount * 1000)); // 1s, 2s, 3s
          } else {
            throw new Error(`Failed to fetch message after ${maxRetries} attempts: ${fetchError}`);
          }
        }
      }

      if (!message || !(message as any).envelope || !(message as any).flags) {
        console.error('❌ Invalid message structure received:', {
          hasMessage: !!message,
          hasEnvelope: !!(message as any).envelope,
          hasFlags: !!(message as any).flags,
          uid: newMessageUid
        });
        return;
      }

      console.log('✅ Message fetched successfully:', {
        uid: newMessageUid,
        messageId: (message as any).envelope.messageId,
        subject: (message as any).envelope.subject,
        from: (message as any).envelope.from?.[0]?.address
      });

      // Check if email already exists to avoid duplicates
      const existingEmail = await this.prisma.email.findFirst({
        where: {
          accountId: account.id,
          messageId: (message as any).envelope.messageId
        }
      });

      if (existingEmail) {
        console.log(`📧 Email already exists, skipping: ${(message as any).envelope.messageId}`);
        return;
      }

      let bodyText = null;
      let bodyHtml = null;

      // Only fetch full content if explicitly requested (lazy loading)
      // For new emails, we only store metadata initially
      
      const emailData = {
        accountId: account.id,
        messageId: (message as any).envelope.messageId || `${newMessageUid}@${account.imapHost}`,
        subject: (message as any).envelope.subject || '',
        from: (message as any).envelope.from?.[0]?.address || '',
        to: (message as any).envelope.to?.map((addr: any) => addr.address).join(', ') || '',
        cc: (message as any).envelope.cc?.map((addr: any) => addr.address).join(', ') || '',
        bodyText,
        bodyHtml,
        isRead: (message as any).flags.has('\\Seen'),
        isStarred: (message as any).flags.has('\\Flagged'),
        isDeleted: (message as any).flags.has('\\Deleted'),
        folder: 'INBOX',
        receivedAt: new Date((message as any).envelope.date || Date.now()),
        sentAt: (message as any).envelope.date ? new Date((message as any).envelope.date) : null
      };

      const savedEmail = await this.prisma.email.create({
        data: emailData
      });

      console.log('💾 Email saved to database:', savedEmail.id);

      // Send real-time notification via Socket.io
      io.to(`user-${account.userId}`).emit('new-email', {
        email: savedEmail,
        account: {
          id: account.id,
          email: account.email
        }
      });

      // Send push notification via FCM (async, non-blocking)
      setImmediate(async () => {
        try {
          console.log('📱 Sending push notification for email:', savedEmail.id);
          await notificationService.sendEmailNotification(account.userId, {
            id: savedEmail.id,
            subject: savedEmail.subject || '(Sin Asunto)',
            from: savedEmail.from || 'Desconocido',
            accountId: savedEmail.accountId
          });
          console.log('✅ Push notification sent successfully');
        } catch (error) {
          console.error('❌ Error sending push notification:', error);
        }
      });

      console.log(`New email saved and notified: ${savedEmail.id}`);
    } catch (error) {
      console.error('Error handling new email:', error);
    }
  }

  private async handleEmailDeleted(account: EmailAccount, data: any): Promise<void> {
    try {
      await this.prisma.email.updateMany({
        where: {
          accountId: account.id,
          isDeleted: false
        },
        data: {
          isDeleted: true
        }
      });

      io.to(`user-${account.userId}`).emit('email-deleted', {
        accountId: account.id,
        uid: data.uid
      });

      console.log(`Email deleted notification sent for account: ${account.email}`);
    } catch (error) {
      console.error('Error handling email deletion:', error);
    }
  }

  async testConnection(account: Partial<EmailAccount>): Promise<boolean> {
    try {
      if (!account.imapHost || !account.emailUser || !account.emailPass) {
        throw new Error('Missing required connection parameters');
      }

      const decryptedPassword = EncryptionService.decrypt(account.emailPass);

      const client = new ImapFlow({
        host: account.imapHost,
        port: account.imapPort || 993,
        secure: account.imapSecure !== false,
        auth: {
          user: account.emailUser,
          pass: decryptedPassword
        },
        logger: false
      });

      await client.connect();
      await client.logout();
      
      return true;
    } catch (error) {
      console.error('IMAP connection test failed:', error);
      return false;
    }
  }

  async syncEmails(account: EmailAccount, limit: number = 50): Promise<void> {
      let client = this.connections.get(account.id);
      let connectionOpenedForSync = false;

      try {
        if (!client) {
          client = await this.connectAccount(account);
          connectionOpenedForSync = true;
        }

        const mailbox = await client.mailboxOpen('INBOX');
        const totalMessages = mailbox.exists;
        // Traemos un rango, pero optimizamos el fetch
        const start = Math.max(1, totalMessages - limit + 1);
        const range = `${start}:${totalMessages}`;
        
        console.log(`📧 Obteniendo datos de IMAP: ${range}`);
        const fetchCursor = await client.fetch(range, { 
          uid: true, 
          flags: true, 
          envelope: true
          // REMOVED: source: true - Lazy loading, solo metadatos en sync
        });

        const downloadedData = [];
        for await (const msg of fetchCursor) {
          // LAZY LOADING: Solo guardar metadatos, sin cuerpos ni adjuntos
          downloadedData.push({
            uid: msg.uid,
            envelope: msg.envelope,
            flags: Array.from(msg.flags || []), // Convertimos Set a Array para evitar errores
            bodyText: null, // Lazy loading - se descargará bajo demanda
            bodyHtml: null  // Lazy loading - se descargará bajo demanda
          });
        }

        // Liberar IMAP antes de la carga masiva en DB
        if (connectionOpenedForSync) {
          await client.logout();
          this.connections.delete(account.id);
          connectionOpenedForSync = false; 
        }

        console.log(`💾 Guardando ${downloadedData.length} mensajes en DB...`);

        for (const msg of downloadedData) {
          try {
            // Pequeño delay para dejar respirar a MySQL con cuerpos grandes
            await new Promise(resolve => setTimeout(resolve, 50));

            // Check if email already exists to avoid conflicts
            const existingEmail = await this.prisma.email.findFirst({
              where: {
                accountId: account.id,
                uid: msg.uid
              }
            });

            if (!existingEmail) {
              await this.prisma.email.create({
                data: {
                  accountId: account.id,
                  uid: msg.uid,
                  messageId: msg.envelope?.messageId || `${msg.uid}-${Date.now()}`,
                  subject: msg.envelope?.subject || '(Sin Asunto)',
                  from: msg.envelope?.from?.[0]?.address || 'desconocido',
                  to: msg.envelope?.to?.map((addr: any) => addr.address).join(', ') || '',
                  cc: msg.envelope?.cc?.map((addr: any) => addr.address).join(', ') || '',
                  isRead: msg.flags?.includes('\\Seen') || false,
                  isStarred: msg.flags?.includes('\\Flagged') || false,
                  isDeleted: msg.flags?.includes('\\Deleted') || false,
                  folder: 'INBOX',
                  receivedAt: new Date(msg.envelope?.date || Date.now()),
                  sentAt: msg.envelope?.date ? new Date(msg.envelope.date) : null,
                  bodyText: null,
                  bodyHtml: null
                }
              });
            }
          } catch (dbError: any) {
            console.error(`❌ Error DB en UID ${msg.uid}:`, dbError.message);
            // Si el error es de conexión, reintentamos conectar Prisma
            if (dbError.message.includes('connection') || dbError.message.includes('closed')) {
              await this.prisma.$connect();
            }
          }
        }

        await this.prisma.emailAccount.update({
          where: { id: account.id },
          data: { lastSyncAt: new Date() }
        });

        console.log(`✅ Sincronización finalizada.`);
      } catch (error) {
        console.error('❌ Error crítico en syncEmails:', error);
      } finally {
        if (connectionOpenedForSync && client) {
          await client.logout();
          this.connections.delete(account.id);
        }
      }
    }

  getActiveConnections(): string[] {
    return Array.from(this.connections.keys());
  }

  async getEmailContent(accountId: string, messageId: string): Promise<{ bodyText: string | null; bodyHtml: string | null; attachments?: any[] } | null> {
    let client = this.connections.get(accountId);
    let connectionOpenedForContent = false;

    try {
      // Get account details from database
      const account = await this.prisma.emailAccount.findFirst({
        where: { id: accountId },
        select: {
          id: true,
          email: true,
          imapHost: true,
          imapPort: true,
          imapSecure: true,
          emailUser: true,
          emailPass: true
        }
      });

      if (!account) {
        throw new Error('Account not found');
      }

      // Auto-connect if not connected
      if (!client) {
        console.log(`🔌 Auto-connecting for content: ${account.email}`);
        const emailAccount: EmailAccount = {
          id: account.id,
          email: account.email,
          imapHost: account.imapHost,
          imapPort: account.imapPort,
          imapSecure: account.imapSecure,
          emailUser: account.emailUser,
          emailPass: account.emailPass,
          userId: '' // Not needed for content retrieval
        };
        
        client = await this.connectAccount(emailAccount);
        connectionOpenedForContent = true;
      }

      // Get email UID from database instead of parsing messageId
      const emailRecord = await this.prisma.email.findFirst({
        where: { messageId },
        select: { uid: true, accountId: true, id: true }
      });

      if (!emailRecord || !emailRecord.uid) {
        console.log(`❌ Email not found in database: ${messageId}`);
        throw new Error('Email not found in database');
      }

      console.log(`🔍 Debug: messageId=${messageId}, db uid=${emailRecord.uid}`);

      // Fetch the specific message with source using real UID from DB
      const message = await client.fetchOne(emailRecord.uid, { source: true }, { uid: true });
      
      if (!message || !message.source) {
        console.log(`⚠️ Message not found on server: UID ${emailRecord.uid}`);
        return null;
      }

      // Parse email content
      const parsed = await simpleParser(message.source);
      
      // Update email record with parsed content
      await this.prisma.email.update({
        where: { id: emailRecord.id },
        data: {
          bodyText: parsed.text || null,
          bodyHtml: parsed.html || null
        }
      });

      console.log(`✅ Updated email content in DB: ${messageId}`);
      
      // Process attachments if any
      const attachments = [];
      if (parsed.attachments && parsed.attachments.length > 0) {
        console.log(`📎 Processing ${parsed.attachments.length} attachments for message: ${messageId}`);
        
        for (const attachment of parsed.attachments) {
          if (attachment.filename && attachment.content) {
            try {
              const savedFile = await FileStorageService.saveAttachment(
                emailRecord.accountId,
                emailRecord.uid,
                attachment.filename,
                attachment.content
              );
              
              // Save attachment to database
              const attachmentRecord = await this.prisma.attachment.create({
                data: {
                  emailId: emailRecord.id,
                  filename: attachment.filename,
                  contentType: attachment.contentType,
                  size: savedFile.size,
                  path: savedFile.path
                }
              });
              
              attachments.push({
                id: attachmentRecord.id,
                filename: attachment.filename,
                contentType: attachment.contentType,
                size: savedFile.size,
                path: savedFile.path
              });
              
              console.log(`✅ Saved attachment: ${attachment.filename} (${savedFile.size} bytes)`);
            } catch (error) {
              console.error(`❌ Failed to save attachment ${attachment.filename}:`, error);
            }
          }
        }
      }
      
      console.log(`✅ Retrieved content for message: ${messageId}`);
      
      return {
        bodyText: parsed.text || null,
        bodyHtml: parsed.html || null,
        attachments
      };

    } catch (error) {
      console.error(`❌ Failed to get email content:`, error);
      return null;
    } finally {
      // Close connection only if we opened it for this operation
      if (connectionOpenedForContent && client) {
        try {
          console.log(`🔌 Closing temporary connection for content retrieval`);
          await client.logout();
          this.connections.delete(accountId);
        } catch (closeError) {
          console.error('Error closing temporary connection:', closeError);
        }
      }
    }
  }

  private handleConnectionError(account: EmailAccount, error: Error): void {
    console.error(`❌ IMAP connection error for ${account.email}:`, error.message);
    
    // Remove broken connection by email key
    this.connections.delete(account.email);
    
    // Schedule reconnection
    this.scheduleReconnect(account);
  }

  private scheduleReconnect(account: EmailAccount, attempt: number = 1): void {
    // Clear any existing timer
    const existingTimer = this.reconnectTimers.get(account.email);
    if (existingTimer) {
      clearTimeout(existingTimer);
    }

    if (attempt > this.maxReconnectAttempts) {
      console.error(`🚫 Max reconnection attempts reached for ${account.email}`);
      return;
    }

    const delay = this.reconnectDelay * attempt; // Exponential backoff
    console.log(`⏰ Scheduling reconnection for ${account.email} in ${delay/1000}s (attempt ${attempt}/${this.maxReconnectAttempts})`);

    const timer = setTimeout(async () => {
      try {
        console.log(`🔄 Attempting to reconnect ${account.email}...`);
        await this.connectAccount(account);
        await this.startIdleMode(account);
        console.log(`✅ Successfully reconnected ${account.email}`);
      } catch (error) {
        console.error(`❌ Reconnection failed for ${account.email}:`, error);
        this.scheduleReconnect(account, attempt + 1);
      }
    }, delay);

    this.reconnectTimers.set(account.email, timer);
  }

  async disconnectAll(): Promise<void> {
    const disconnectPromises = Array.from(this.connections.keys()).map(accountEmail => 
      this.disconnectAccount(accountEmail)
    );
    
    await Promise.all(disconnectPromises);
  }
}
