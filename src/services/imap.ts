import { ImapFlow } from 'imapflow';
import { EncryptionService } from '../utils/encryption';
import { PrismaClient } from '@prisma/client';
import { io } from '../index';
import { simpleParser } from 'mailparser';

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
  private connections: Map<string, ImapFlow> = new Map();
  private reconnectTimers: Map<string, NodeJS.Timeout> = new Map();
  private maxReconnectAttempts = 5;
  private reconnectDelay = 5000; // 5 seconds

  constructor() {
    //this.prisma = new PrismaClient();
  }

  async connectAccount(account: EmailAccount): Promise<ImapFlow> {
    try {
      // Close existing connection if any
      await this.disconnectAccount(account.id);
      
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
        this.scheduleReconnect(account);
      });

      await client.connect();

      this.connections.set(account.id, client);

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

  async disconnectAccount(accountId: string): Promise<void> {
    // Clear any pending reconnect timer
    const reconnectTimer = this.reconnectTimers.get(accountId);
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      this.reconnectTimers.delete(accountId);
    }

    const client = this.connections.get(accountId);
    if (client) {
      try {
        await client.logout();
        this.connections.delete(accountId);
        console.log(`🔌 Disconnected from IMAP for account: ${accountId}`);
      } catch (error) {
        console.error(`Error disconnecting from IMAP:`, error);
        // Force remove connection even if logout fails
        this.connections.delete(accountId);
      }
    }
  }

  async startIdleMode(account: EmailAccount): Promise<void> {
    const client = this.connections.get(account.id);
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
      const client = this.connections.get(account.id);
      if (!client) return;

      const message = await client.fetchOne(data.uid, { uid: true, flags: true, envelope: true, source: true });
      
      if (!message || !message.envelope || !message.flags) {
        console.error('Invalid message structure received');
        return;
      }

      // Parse email content if source is available
      let bodyText: string | null = null;
      let bodyHtml: string | null = null;
      
      if (message.source) {
        try {
          const parsed = await simpleParser(message.source);
          bodyText = parsed.text || null;
          bodyHtml = parsed.html || null;
        } catch (parseError) {
          console.error('Failed to parse email content:', parseError);
        }
      }
      
      const emailData = {
        accountId: account.id,
        messageId: message.envelope.messageId || `${data.uid}@${account.imapHost}`,
        subject: message.envelope.subject || '',
        from: message.envelope.from?.[0]?.address || '',
        to: message.envelope.to?.map((addr: any) => addr.address).join(', ') || '',
        cc: message.envelope.cc?.map((addr: any) => addr.address).join(', ') || '',
        bodyText,
        bodyHtml,
        isRead: message.flags.has('\\Seen'),
        isStarred: message.flags.has('\\Flagged'),
        isDeleted: message.flags.has('\\Deleted'),
        folder: 'INBOX',
        receivedAt: new Date(message.envelope.date || Date.now()),
        sentAt: message.envelope.date ? new Date(message.envelope.date) : null
      };

      const savedEmail = await this.prisma.email.create({
        data: emailData
      });

      io.to(`user-${account.userId}`).emit('new-email', {
        email: savedEmail,
        account: {
          id: account.id,
          email: account.email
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
          envelope: true,
          source: true // Necesario para el parser
        });

        const downloadedData = [];
        for await (const msg of fetchCursor) {
          let bodyText = null;
          let bodyHtml = null;

          // Solo parseamos los cuerpos de los últimos 15 para no saturar memoria/red
          if (msg.uid > totalMessages - 15 && msg.source) {
            try {
              const parsed = await simpleParser(msg.source);
              bodyText = parsed.text || null;
              bodyHtml = parsed.html || null;
            } catch (e) {
              console.error("Error parseando UID:", msg.uid);
            }
          }

          downloadedData.push({
            uid: msg.uid,
            envelope: msg.envelope,
            flags: Array.from(msg.flags || []), // Convertimos Set a Array para evitar errores
            bodyText,
            bodyHtml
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

            await this.prisma.email.upsert({
              where: {
                accountId_uid: {
                  accountId: account.id,
                  uid: msg.uid
                }
              },
              update: {
                isRead: msg.flags.includes('\\Seen'),
                isStarred: msg.flags.includes('\\Flagged'),
                bodyText: msg.bodyText, // Actualiza si antes estaba vacío
                bodyHtml: msg.bodyHtml,
                updatedAt: new Date()
              },
              create: {
                uid: msg.uid,
                accountId: account.id,
                messageId: msg.envelope.messageId || `${msg.uid}-${Date.now()}`,
                subject: msg.envelope.subject || '(Sin Asunto)',
                from: msg.envelope.from?.[0]?.address || 'desconocido',
                to: msg.envelope.to?.map((addr: any) => addr.address).join(', ') || '',
                cc: msg.envelope.cc?.map((addr: any) => addr.address).join(', ') || '',
                isRead: msg.flags.includes('\\Seen'),
                isStarred: msg.flags.includes('\\Flagged'),
                folder: 'INBOX',
                receivedAt: new Date(msg.envelope.date || Date.now()),
                sentAt: msg.envelope.date ? new Date(msg.envelope.date) : null,
                bodyText: msg.bodyText,
                bodyHtml: msg.bodyHtml
              }
            });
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

  async getEmailContent(accountId: string, messageId: string): Promise<{ bodyText: string | null; bodyHtml: string | null } | null> {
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

      // Extract UID from messageId
      const uidMatch = messageId.match(/^(\d+)@/);
      const uid = uidMatch ? parseInt(uidMatch[1]) : null;

      if (!uid) {
        throw new Error('Invalid messageId format');
      }

      // Fetch the specific message with source
      const message = await client.fetchOne(uid, { source: true }, { uid: true });
      
      if (!message || !message.source) {
        console.log(`⚠️ Message not found on server: ${messageId}`);
        return null;
      }

      // Parse email content
      const parsed = await simpleParser(message.source);
      
      console.log(`✅ Retrieved content for message: ${messageId}`);
      
      return {
        bodyText: parsed.text || null,
        bodyHtml: parsed.html || null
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
    
    // Remove the broken connection
    this.connections.delete(account.id);
    
    // Schedule reconnection
    this.scheduleReconnect(account);
  }

  private scheduleReconnect(account: EmailAccount, attempt: number = 1): void {
    // Clear any existing timer
    const existingTimer = this.reconnectTimers.get(account.id);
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

    this.reconnectTimers.set(account.id, timer);
  }

  async disconnectAll(): Promise<void> {
    const disconnectPromises = Array.from(this.connections.keys()).map(accountId => 
      this.disconnectAccount(accountId)
    );
    
    await Promise.all(disconnectPromises);
  }
}
