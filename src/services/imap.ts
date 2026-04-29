import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { prisma } from '../lib/prisma';
import { EncryptionService } from '../utils/encryption';
import { FileStorageService } from '../utils/fileStorage';
import { notificationService } from './notificationService';
import { io } from '../index'; // Import io for socket emissions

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
  private idleModeAccounts: Set<string> = new Set(); // Track accounts in IDLE mode
  private reconnectTimers: Map<string, NodeJS.Timeout> = new Map(); // Key: email address
  private reconnectAttempts: Map<string, number> = new Map(); // Key: email address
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
        console.log(`[IMAP] Reusing existing connection for account: ${account.email}`);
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
        this.idleModeAccounts.delete(account.email); // Remove from IDLE set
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
        // Remove from IDLE set before disconnecting
        this.idleModeAccounts.delete(accountEmail);
        await client.logout();
        this.connections.delete(accountEmail);
        console.log(`🔌 Disconnected from IMAP for account: ${accountEmail}`);
      } catch (error) {
        console.error(`Error disconnecting from IMAP:`, error);
        // Force remove connection even if logout fails
        this.connections.delete(accountEmail);
        this.idleModeAccounts.delete(accountEmail);
      }
    }
  }

  async startIdleMode(account: EmailAccount): Promise<void> {
    const client = this.connections.get(account.email); // Use email as key
    if (!client) {
      throw new Error('IMAP client not connected');
    }

    // Check if IDLE mode is already active for this account
    if (this.idleModeAccounts.has(account.email)) {
      console.log(`🔄 IDLE mode already active for account: ${account.email}`);
      return;
    }

    try {
      await client.idle();
      this.idleModeAccounts.add(account.email); // Mark IDLE mode as active
      console.log(`IDLE mode started for account: ${account.email}`);
    } catch (error) {
      console.error(`Failed to start IDLE mode:`, error);
      this.idleModeAccounts.delete(account.email); // Remove from IDLE set on error
      throw error;
    }
  }

  private async handleNewEmail(account: EmailAccount, data: any): Promise<void> {
    try {
      const client = this.connections.get(account.email); // Use email as key
      if (!client) return;

      // Ensure INBOX is selected before any operation
      try {
        await client.mailboxOpen('INBOX');
        console.log(`📂 INBOX seleccionada para ${account.email}`);
      } catch (mailboxError) {
        console.error(`❌ Error seleccionando INBOX:`, mailboxError);
        return;
      }

      console.log('🔍 Debug message structure:', JSON.stringify(data));

      // The 'exists' event gives us total count, but we need to UID of the new message
      // The new message will be at position 'count' (the latest message)
      let newMessageUid = data.count; // The new message UID is the current total count
      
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

      // Validate UID and search by Message-ID if null
      if (!newMessageUid) {
        console.error('❌ UID is null, searching by Message-ID');
        
        try {
          // Fallback: fetch recent messages and find matching (method that works)
          const status = await client.status('INBOX', { messages: true });
          const totalMessages = status.messages || 0;
          const startRange = Math.max(1, totalMessages - 50);
          
          const recentMessages = [];
          const iterator = client.fetch(`${startRange}:*`, { envelope: true }, { uid: true });
          
          for await (const msg of iterator) {
            recentMessages.push(msg);
          }

          const matchingMessage = recentMessages.find(msg => 
            msg.envelope && msg.envelope.messageId === (message as any).envelope.messageId
          );

          if (matchingMessage && matchingMessage.uid) {
            newMessageUid = matchingMessage.uid;
            console.log(`✅ Found UID by fallback search: ${newMessageUid}`);
          } else {
            console.error('❌ Could not find UID by fallback search, skipping email');
            return;
          }
        } catch (searchError) {
          console.error('❌ Error in fallback search:', searchError);
          return;
        }
      }

      // Final validation: Ensure UID is not null before proceeding
      if (!newMessageUid) {
        console.error('❌ UID is still null after all attempts, skipping email');
        return; // Do not save email without UID
      }

      // Find ALL accounts that share this email address
      const allSharedAccounts = await this.prisma.emailAccount.findMany({
        where: { 
          email: account.email,
          isActive: true 
        },
        select: { id: true, userId: true, email: true }
      });

      console.log(`👥 Found ${allSharedAccounts.length} accounts sharing email: ${account.email}`);

      // Check if email already exists for any of these accounts
      const existingEmail = await this.prisma.email.findFirst({
        where: {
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
      
      // Save email for ALL accounts that share this email address
      const savedEmails: any[] = [];
      const processedAccountIds = new Set<string>(); // Prevent duplicates
      
      for (const sharedAccount of allSharedAccounts) {
        // Skip if already processed this account
        if (processedAccountIds.has(sharedAccount.id)) {
          console.log(`⚠️ Account ${sharedAccount.id} already processed, skipping`);
          continue;
        }
        processedAccountIds.add(sharedAccount.id);

        const emailData = {
          accountId: sharedAccount.id,
          uid: newMessageUid, // Asegurar que el UID se guarde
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

        let savedEmail;
        try {
          savedEmail = await this.prisma.email.upsert({
            where: { messageId: emailData.messageId },
            update: emailData,
            create: emailData
          });
          console.log(`💾 Email saved to database for account ${sharedAccount.id}:`, savedEmail.id);
          savedEmails.push(savedEmail);
        } catch (error: any) {
          // Handle P2002 Unique constraint failed
          if (error.code === 'P2002' && error.meta?.target?.includes('messageId')) {
            console.log(`⚠️ Email already exists for account ${sharedAccount.id}, ensuring correct account relationship`);
            
            // Find existing email and ensure it's linked to correct account
            const existingEmail = await this.prisma.email.findFirst({
              where: { messageId: emailData.messageId }
            });
            
            if (existingEmail && existingEmail.accountId !== sharedAccount.id) {
              // Create separate record for this account
              savedEmail = await this.prisma.email.create({
                data: { ...emailData, id: undefined } // Remove ID to create new record
              });
              console.log(`✅ Created additional email record for account ${sharedAccount.id}:`, savedEmail.id);
              savedEmails.push(savedEmail);
            } else {
              savedEmail = existingEmail;
              savedEmails.push(savedEmail);
            }
          } else {
            console.error(`❌ Error saving email for account ${sharedAccount.id}:`, error);
            continue; // Skip to next account
          }
        }
      }

      // Single notification batch to prevent duplicates
      setImmediate(async () => {
        try {
          console.log(`📢 Sending batch notifications for ${savedEmails.length} emails`);
          
          // Group notifications by account to avoid duplicates
          const notificationsByAccount = new Map<string, any[]>();
          
          for (const savedEmail of savedEmails) {
            const accountId = savedEmail.accountId;
            if (!notificationsByAccount.has(accountId)) {
              notificationsByAccount.set(accountId, []);
            }
            notificationsByAccount.get(accountId)!.push(savedEmail);
          }

          // Send one notification per account
          for (const [accountId, emails] of notificationsByAccount) {
            const roomName = `account_${accountId}`;
            console.log(`📢 EMITIENDO A SALA: ${roomName} (ID: ${accountId})`);
            console.log(`DEBUG: Sala ${roomName} tiene ${io.sockets.adapter.rooms.get(roomName)?.size || 0} usuarios`);
            
            // Send only the first email to avoid duplicates in the same account
            io.to(roomName).emit('new_email', emails[0]);
          }
        } catch (notificationError) {
          console.error(`❌ Error sending batch notifications:`, notificationError);
        }
      });

      // Single push notification batch
      setImmediate(async () => {
        try {
          console.log(`📱 Sending batch push notifications`);
          
          // Group push notifications by user to avoid duplicates
          const notificationsByUser = new Map<string, any[]>();
          
          for (const sharedAccount of allSharedAccounts) {
            const userId = sharedAccount.userId;
            if (!notificationsByUser.has(userId)) {
              notificationsByUser.set(userId, []);
            }
            
            // Find the saved email for this account
            const savedEmail = savedEmails.find(email => email.accountId === sharedAccount.id);
            if (savedEmail) {
              notificationsByUser.get(userId)!.push({
                ...savedEmail,
                targetUserId: userId
              });
            }
          }

          // Send one push notification per user
          for (const [userId, emails] of notificationsByUser) {
            if (emails.length > 0) {
              const email = emails[0]; // Send only first email to avoid duplicates
              console.log(`📱 Sending push notification to user ${userId}: ${email.id}`);
              
              await notificationService.sendEmailNotification(userId, {
                id: email.id,
                subject: email.subject || '(Sin Asunto)',
                from: email.from || 'Desconocido',
                accountId: email.accountId
              });
              
              console.log(`✅ Push notification sent to user ${userId}`);
            }
          }
        } catch (error) {
          console.error(`❌ Error sending batch push notifications:`, error);
        }
      });

      console.log(`✅ Email processed and saved for all ${allSharedAccounts.length} accounts sharing ${account.email}`);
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
              const emailData = {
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
              };

              await this.prisma.email.upsert({
                where: { messageId: emailData.messageId },
                update: emailData,
                create: emailData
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

        // Emit initial sync complete event with recent emails
        try {
          console.log(`📢 Emitting initial_sync_complete for account: ${account.id}`);
          
          // Get the most recent 20 emails for this account
          const recentEmails = await this.prisma.email.findMany({
            where: {
              accountId: account.id,
              folder: 'INBOX',
              isDeleted: false
            },
            include: {
              account: {
                select: {
                  id: true,
                  email: true,
                  displayName: true
                }
              }
            },
            orderBy: { receivedAt: 'desc' },
            take: 20
          });

          console.log(`📧 Found ${recentEmails.length} recent emails to send to UI`);

          // Also get all accounts that share this email address
          const allSharedAccounts = await this.prisma.emailAccount.findMany({
            where: { 
              email: account.email.toLowerCase(), 
              isActive: true 
            },
            select: { id: true, userId: true }
          });

          // Emit to all accounts that share this email
          for (const sharedAccount of allSharedAccounts) {
            const roomName = `account_${sharedAccount.id}`;
            
            // Get emails for this specific shared account
            const sharedAccountEmails = await this.prisma.email.findMany({
              where: {
                accountId: sharedAccount.id,
                folder: 'INBOX',
                isDeleted: false
              },
              include: {
                account: {
                  select: {
                    id: true,
                    email: true,
                    displayName: true
                  }
                }
              },
              orderBy: { receivedAt: 'desc' },
              take: 20
            });

            console.log(`📢 Emitting initial_sync_complete to room: ${roomName} with ${sharedAccountEmails.length} emails`);
            
            io.to(roomName).emit('initial_sync_complete', {
              accountId: sharedAccount.id,
              email: account.email,
              emails: sharedAccountEmails,
              total: sharedAccountEmails.length,
              timestamp: new Date().toISOString()
            });
          }

          console.log(`✅ initial_sync_complete events sent to all ${allSharedAccounts.length} shared accounts`);
        } catch (emitError) {
          console.error('❌ Error emitting initial_sync_complete:', emitError);
        }
      } catch (error) {
        console.error('❌ Error crítico en syncEmails:', error);
      }
  }

  private handleConnectionError(account: EmailAccount, error: Error): void {
    console.error(`❌ IMAP connection error for ${account.email}:`, error.message);
    
    // Remove broken connection by email key
    this.connections.delete(account.email);
    
    // Remove from IDLE set since connection is broken
    this.idleModeAccounts.delete(account.email);
    
    // Schedule reconnection
    this.scheduleReconnect(account);
  }

  private scheduleReconnect(account: EmailAccount): void {
    const accountKey = account.email; // Use email as key
    
    // Clear existing timer for this account
    const existingTimer = this.reconnectTimers.get(accountKey);
    if (existingTimer) {
      clearTimeout(existingTimer);
      this.reconnectTimers.delete(accountKey);
    }

    // Don't reconnect if we've exceeded max attempts
    const reconnectAttempts = this.reconnectAttempts.get(accountKey) || 0;
    if (reconnectAttempts >= this.maxReconnectAttempts) {
      console.error(`❌ Max reconnection attempts (${this.maxReconnectAttempts}) exceeded for account: ${account.email}`);
      return;
    }

    // Schedule reconnection with exponential backoff
    const delay = this.reconnectDelay * Math.pow(2, reconnectAttempts);
    console.log(`🔄 Scheduling reconnection for ${account.email} in ${delay}ms (attempt ${reconnectAttempts + 1}/${this.maxReconnectAttempts})`);

    const timer = setTimeout(async () => {
      try {
        console.log(`🔄 Attempting to reconnect account: ${account.email}`);
        
        // Increment attempt counter
        this.reconnectAttempts.set(accountKey, reconnectAttempts + 1);
        
        // Attempt to reconnect
        await this.connectAccount(account);
        
        // If successful, reset attempt counter and start IDLE
        this.reconnectAttempts.set(accountKey, 0);
        this.reconnectTimers.delete(accountKey);
        
        console.log(`✅ Successfully reconnected account: ${account.email}`);
        
        // Start IDLE mode after successful reconnection
        await this.startIdleMode(account);
        
      } catch (error) {
        console.error(`❌ Reconnection failed for ${account.email}:`, error);
        // Schedule another reconnection attempt
        this.scheduleReconnect(account);
      }
    }, delay);

    this.reconnectTimers.set(accountKey, timer);
  }

  async getEmailContent(accountId: string, emailId: string): Promise<{ bodyText: string | null; bodyHtml: string | null; attachments?: any[] } | null> {
    console.log('[DEBUG] Buscando emailId en DB:', emailId);
    console.log('ID RECIBIDO:', emailId);
    console.log('ACCOUNT ID RECIBIDO:', accountId, typeof accountId);
    
    try {
      console.log('Buscando específicamente ID:', emailId);
      
      // Search for email globally by ID - no userId restrictions, no includes
      const emailRecord = await this.prisma.email.findFirst({
        where: { id: emailId }
      });

      if (!emailRecord || !emailRecord.uid) {
        console.log(`❌ Email not found in database: ${emailId}`);
        
        // Log available emails for debugging
        const availableEmails = await this.prisma.email.findMany({
          select: { id: true, messageId: true, subject: true },
          take: 5
        });
        console.log('[DEBUG] Available emails in DB:', availableEmails.map(e => ({ id: e.id, messageId: e.messageId, subject: e.subject })));
        
        throw new Error('Email not found in database');
      }

      console.log('✅ Email encontrado:', { 
        id: emailRecord.id, 
        messageId: emailRecord.messageId, 
        uid: emailRecord.uid,
        accountId: emailRecord.accountId
      });

      // Convert accountId to string and use email's accountId for connection
      const actualAccountId = String(accountId);
      const emailAccountId = emailRecord.accountId;

      console.log('🔍 Using account:', { 
        requested: actualAccountId, 
        emailAccount: emailAccountId,
        match: actualAccountId === emailAccountId
      });

      // Get connection using email's accountId
      let client = this.connections.get(emailAccountId);
      let connectionOpenedForContent = false;

      // Auto-connect if not connected
      if (!client) {
        console.log(`🔌 Auto-connecting for content: ${emailAccountId}`);
        
        // Get account details separately
        const account = await this.prisma.emailAccount.findFirst({
          where: { id: emailAccountId }
        });
        
        if (!account) {
          throw new Error('Account not found for email');
        }
        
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

      console.log(`🔍 Debug: emailId=${emailId}, messageId=${emailRecord.messageId}, db uid=${emailRecord.uid}`);

      // Fetch specific message with source using real UID from DB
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

      console.log(`✅ Updated email content in DB: ${emailId}`);
      
      // Process attachments if any
      const attachments = [];
      if (parsed.attachments && parsed.attachments.length > 0) {
        console.log(`📎 Processing ${parsed.attachments.length} attachments for message: ${emailId}`);
        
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
      
      console.log(`✅ Retrieved content for message: ${emailId}`);
      
      return {
        bodyText: parsed.text || null,
        bodyHtml: parsed.html || null,
        attachments
      };

    } catch (error) {
      console.error(`❌ Failed to get email content:`, error);
      return null;
    }
  }
}
