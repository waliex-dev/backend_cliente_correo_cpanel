import { Request, Response } from 'express';
import { PrismaClient } from '@prisma/client';
import { AuthRequest } from '../middlewares/errorHandler';
import { EncryptionService } from '../utils/encryption';
import nodemailer from 'nodemailer';
import { ImapService } from '../services/imap';
import { prisma } from '../lib/prisma'; // Importa el cliente único

export class EmailController {
  private prisma = prisma;
  private imapService: ImapService;

  constructor() {
    // REMOVED: this.prisma = new PrismaClient(); - Use shared instance
    this.imapService = new ImapService();
  }

  async getEmails(req: AuthRequest, res: Response): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({ error: 'User not authenticated' });
        return;
      }

      const { accountId, email, page = 1, limit = 20, folder = 'INBOX', unreadOnly = false, sync = false } = req.query;

      let where: any = {
        folder: folder as string,
        isDeleted: false
      };

      // PRIORIDAD 1: Si se proporciona email, buscar por dirección de correo (compartido)
      if (email) {
        console.log(`🔍 Searching by email address: ${email}`);
        
        const emailAccount = await this.prisma.emailAccount.findFirst({
          where: { 
            email: (email as string).toLowerCase(), 
            isActive: true 
          },
          select: { id: true, email: true, userId: true }
        });

        if (emailAccount) {
          // Valid email address found - get ALL accounts that share this email
          console.log(`✅ Using email address: ${email} -> primary accountId: ${emailAccount.id}`);
          
          const allSharedAccounts = await this.prisma.emailAccount.findMany({
            where: { 
              email: (email as string).toLowerCase(), 
              isActive: true 
            },
            select: { id: true, userId: true }
          });
          
          const sharedAccountIds = allSharedAccounts.map(acc => acc.id);
          console.log(`👥 Found ${sharedAccountIds.length} accounts sharing email ${email}: ${sharedAccountIds.join(', ')}`);
          
          // Filter by ANY of the shared account IDs
          where.accountId = {
            in: sharedAccountIds
          };
        } else {
          // Email address not found - return empty result
          console.log(`⚠️ Email address ${email} not found in any account`);
          res.json({
            emails: [],
            pagination: {
              page: Number(page),
              limit: Number(limit),
              total: 0,
              pages: 0
            }
          });
          return;
        }
      }
      // PRIORIDAD 2: Si se proporciona accountId específico, buscar por ese ID y también por cuentas compartidas
      else if (accountId) {
        console.log(`🔍 Searching by accountId: ${accountId}`);
        
        const account = await this.prisma.emailAccount.findFirst({
          where: { id: accountId as string, isActive: true },
          select: { id: true, email: true, userId: true }
        });

        if (account) {
          console.log(`✅ Found account: ${accountId} -> email: ${account.email}`);
          
          // Get ALL accounts that share this email address
          const allSharedAccounts = await this.prisma.emailAccount.findMany({
            where: { 
              email: account.email.toLowerCase(), 
              isActive: true 
            },
            select: { id: true, userId: true }
          });
          
          const sharedAccountIds = allSharedAccounts.map(acc => acc.id);
          console.log(`👥 Found ${sharedAccountIds.length} accounts sharing email ${account.email}: ${sharedAccountIds.join(', ')}`);
          
          // Filter by ANY of the shared account IDs
          where.accountId = {
            in: sharedAccountIds
          };
        } else {
          // Invalid accountId - fallback to user's accounts
          console.log(`⚠️ Invalid accountId ${accountId}, falling back to user's accounts`);
          const userAccounts = await this.prisma.emailAccount.findMany({
            where: { 
              userId: req.user.id,
              isActive: true 
            },
            select: { id: true }
          });
          
          const accountIds = userAccounts.map(acc => acc.id);
          where.accountId = {
            in: accountIds
          };
        }
      }
      // PRIORIDAD 3: Sin email ni accountId - obtener todos los emails de las cuentas del usuario
      else {
        // No email or accountId provided - get all emails from accounts linked to this user
        console.log(`📧 Getting emails for user ${req.user.id} (no specific email or accountId)`);
        
        // Find all accounts belonging to this user
        const userAccounts = await this.prisma.emailAccount.findMany({
          where: { 
            userId: req.user.id,
            isActive: true 
          },
          select: { id: true }
        });
        
        const accountIds = userAccounts.map(acc => acc.id);
        
        if (accountIds.length === 0) {
          console.log(`⚠️ User ${req.user.id} has no active accounts`);
          res.json({
            emails: [],
            pagination: {
              page: Number(page),
              limit: Number(limit),
              total: 0,
              pages: 0
            }
          });
          return;
        }
        
        console.log(`👥 Found ${accountIds.length} accounts for user ${req.user.id}: ${accountIds.join(', ')}`);
        
        // Filter by any of the user's accounts
        where.accountId = {
          in: accountIds
        };
      }

      if (unreadOnly === 'true') {
        where.isRead = false;
      }

      console.log(`🔍 Final query where clause:`, JSON.stringify(where));

      const emails = await this.prisma.email.findMany({
        where,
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
        skip: (Number(page) - 1) * Number(limit),
        take: Number(limit)
      });

      const total = await this.prisma.email.count({ where });

      console.log(`📧 Found ${emails.length} emails (total: ${total})`);

      // If sync=true, perform quick IMAP sync for new messages
      if (sync === 'true' && accountId) {
        console.log(`🔄 Quick sync requested for account: ${accountId}`);
        try {
          const account = await this.prisma.emailAccount.findFirst({
            where: { id: accountId as string, isActive: true }
          });

          if (account) {
            const emailAccount: any = {
              id: account.id,
              email: account.email,
              imapHost: account.imapHost,
              imapPort: account.imapPort,
              imapSecure: account.imapSecure,
              emailUser: account.emailUser,
              emailPass: account.emailPass,
              userId: req.user.id
            };

            await this.imapService.syncEmails(emailAccount, 10); // Quick sync for last 10
          }
        } catch (syncError) {
          console.error('Quick sync error:', syncError);
        }
      }

      res.json({
        emails,
        pagination: {
          page: Number(page),
          limit: Number(limit),
          total,
          pages: Math.ceil(total / Number(limit))
        }
      });
    } catch (error) {
      console.error('Error fetching emails:', error);
      res.status(500).json({ error: 'Failed to fetch emails' });
    }
  }

  async getEmailById(req: AuthRequest, res: Response): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({ error: 'User not authenticated' });
        return;
      }

      const { id } = req.params;

      // Get email by ID with lazy loading
      const email = await this.prisma.email.findFirst({
        where: {
          id,
          account: {
            userId: req.user.id
          },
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
        }
      });

      if (!email) {
        res.status(404).json({ error: 'Email not found' });
        return;
      }

      // If body content is missing, try to retrieve it from IMAP (Lazy Loading)
      if (!email.bodyText && !email.bodyHtml) {
        console.log(`📥 LAZY LOADING: Fetching missing content for email: ${email.subject}`);
        
        // Log what we're sending to verify
        const uidToSend = (email as any).uid;
        console.log('Solicitando UID:', uidToSend);
        
        // Get account info for IMAP connection
        const account = await this.prisma.emailAccount.findFirst({
          where: { id: email.accountId, userId: req.user.id, isActive: true }
        });

        if (account) {
          const emailAccount: any = {
            id: account.id,
            email: account.email,
            imapHost: account.imapHost,
            imapPort: account.imapPort,
            imapSecure: account.imapSecure,
            emailUser: account.emailUser,
            emailPass: account.emailPass,
            userId: req.user.id
          };

          // Get content using UID for precise mapping
          const content = await this.imapService.getEmailContent(emailAccount, email.id);
        
          if (content) {
            // Update database with retrieved content
            const updatedEmail = await this.prisma.email.update({
              where: { id: email.id },
              data: {
                bodyText: content.bodyText,
                bodyHtml: content.bodyHtml
              },
              include: {
                account: {
                  select: {
                    id: true,
                    email: true,
                    displayName: true
                  }
                }
              }
            });
            
            console.log(`✅ LAZY LOADED: Updated email content for: ${email.subject}`);
            res.json({ email: updatedEmail });
            return;
          } else {
            console.log(`⚠️ LAZY LOADING: Could not retrieve content from server for: ${email.subject}`);
            // Return email with empty bodies rather than error
            res.json({ email });
            return;
          }
        } else {
          console.log(`⚠️ LAZY LOADING: Account not found for email: ${email.subject}`);
          res.json({ email });
          return;
        }
      }

      res.json({ email });
    } catch (error) {
      console.error('Get email by ID error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  }

  async sendEmail(req: AuthRequest, res: Response): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({ error: 'User not authenticated' });
        return;
      }

      const { accountId, to, subject, body, bodyHtml, cc, bcc } = req.body;

      if (!accountId || !to || !subject) {
        res.status(400).json({ error: 'Account ID, recipient, and subject are required' });
        return;
      }

      // Get email account with SMTP credentials
      const account = await this.prisma.emailAccount.findFirst({
        where: {
          id: accountId,
          userId: req.user.id,
          isActive: true
        }
      });

      if (!account) {
        res.status(404).json({ error: 'Email account not found or inactive' });
        return;
      }

      if (!account.smtpHost || !account.smtpPort) {
        res.status(400).json({ error: 'SMTP configuration not found for this account' });
        return;
      }

      // Decrypt SMTP password
      const decryptedPassword = EncryptionService.decrypt(account.emailPass);

      // Create nodemailer transporter
      const transporter = nodemailer.createTransport({
        host: account.smtpHost,
        port: account.smtpPort,
        secure: account.smtpSecure,
        auth: {
          user: account.emailUser,
          pass: decryptedPassword
        }
      });

      // Prepare email data
      const mailOptions: nodemailer.SendMailOptions = {
        from: `${account.displayName || account.email} <${account.email}>`,
        to: to,
        subject: subject,
        text: body || '',
        html: bodyHtml || body || ''
      };

      if (cc) mailOptions.cc = cc;
      if (bcc) mailOptions.bcc = bcc;

      // Send email
      const info = await transporter.sendMail(mailOptions);

      // Save sent email to database
      const savedEmail = await this.prisma.email.create({
        data: {
          accountId: account.id,
          messageId: info.messageId || `sent-${Date.now()}@${account.smtpHost}`,
          subject: subject,
          from: account.email,
          to: Array.isArray(to) ? to.join(', ') : to,
          cc: cc ? (Array.isArray(cc) ? cc.join(', ') : cc) : null,
          bcc: bcc ? (Array.isArray(bcc) ? bcc.join(', ') : bcc) : null,
          bodyText: body || null,
          bodyHtml: bodyHtml || null,
          isRead: true,
          isStarred: false,
          isDeleted: false,
          folder: 'SENT',
          receivedAt: new Date(),
          sentAt: new Date()
        },
        include: {
          account: {
            select: {
              id: true,
              email: true,
              displayName: true
            }
          }
        }
      });

      console.log(`✅ Email sent successfully: ${info.messageId}`);

      res.status(201).json({
        message: 'Email sent successfully',
        email: savedEmail,
        messageId: info.messageId,
        response: info.response
      });

    } catch (error) {
      console.error('Send email error:', error);
      
      // Handle specific nodemailer errors
      if (error instanceof Error) {
        if (error.message.includes('ECONNREFUSED')) {
          res.status(503).json({ error: 'SMTP server connection refused' });
          return;
        }
        if (error.message.includes('EAUTH')) {
          res.status(401).json({ error: 'SMTP authentication failed' });
          return;
        }
        if (error.message.includes('ENOTFOUND')) {
          res.status(400).json({ error: 'SMTP server not found' });
          return;
        }
      }
      
      res.status(500).json({ error: 'Failed to send email' });
    }
  }

  async markAsRead(req: AuthRequest, res: Response): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({ error: 'User not authenticated' });
        return;
      }

      const { id } = req.params;
      const { isRead } = req.body;

      const email = await this.prisma.email.findFirst({
        where: {
          id,
          account: {
            userId: req.user.id
          }
        }
      });

      if (!email) {
        res.status(404).json({ error: 'Email not found' });
        return;
      }

      const updatedEmail = await this.prisma.email.update({
        where: { id },
        data: { isRead: isRead !== undefined ? isRead : true }
      });

      res.json({ email: updatedEmail });
    } catch (error) {
      console.error('Mark as read error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  }

  async toggleStar(req: AuthRequest, res: Response): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({ error: 'User not authenticated' });
        return;
      }

      const { id } = req.params;

      const email = await this.prisma.email.findFirst({
        where: {
          id,
          account: {
            userId: req.user.id
          }
        }
      });

      if (!email) {
        res.status(404).json({ error: 'Email not found' });
        return;
      }

      const updatedEmail = await this.prisma.email.update({
        where: { id },
        data: { isStarred: !email.isStarred }
      });

      res.json({ email: updatedEmail });
    } catch (error) {
      console.error('Toggle star error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  }

  async deleteEmail(req: AuthRequest, res: Response): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({ error: 'User not authenticated' });
        return;
      }

      const { id } = req.params;

      const email = await this.prisma.email.findFirst({
        where: {
          id,
          account: {
            userId: req.user.id
          }
        }
      });

      if (!email) {
        res.status(404).json({ error: 'Email not found' });
        return;
      }

      await this.prisma.email.update({
        where: { id },
        data: { isDeleted: true }
      });

      res.json({ message: 'Email deleted successfully' });
    } catch (error) {
      console.error('Delete email error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  }

  async getEmailByIdFull(req: AuthRequest, res: Response): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({ error: 'User not authenticated' });
        return;
      }

      const { id } = req.params;

      // Get email by ID with lazy loading
      const email = await this.prisma.email.findFirst({
        where: {
          id,
          account: {
            userId: req.user.id
          },
          isDeleted: false
        },
        include: {
          account: {
            select: {
              id: true,
              email: true,
              displayName: true
            }
          },
          attachmentFiles: true
        }
      });

      if (!email) {
        res.status(404).json({ error: 'Email not found' });
        return;
      }

      // Always fetch full content from IMAP
      console.log(`📥 FULL CONTENT: Fetching complete content for email: ${email.subject}`);
      
      // Get account info for IMAP connection
      const account = await this.prisma.emailAccount.findFirst({
        where: { id: email.accountId, userId: req.user.id, isActive: true }
      });

      if (!account) {
        res.status(404).json({ error: 'Email account not found' });
        return;
      }

      // Fetch full content including attachments
      const content = await this.imapService.getEmailContent(email.accountId, email.id);
      
      if (content) {
        // Update email with fetched content
        await this.prisma.email.update({
          where: { id },
          data: {
            bodyText: content.bodyText,
            bodyHtml: content.bodyHtml
          }
        });
      }

      res.json({
        email,
        content,
        attachments: content?.attachments || []
      });
    } catch (error) {
      console.error('Get email full content error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  }
}
