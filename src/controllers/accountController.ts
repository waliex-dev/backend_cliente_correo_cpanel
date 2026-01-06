import { Request, Response } from 'express';
import { PrismaClient } from '@prisma/client';
import { EncryptionService } from '../utils/encryption';
import { ImapService, EmailAccount } from '../services/imap';
import { AuthRequest } from '../middlewares/errorHandler';

export class AccountController {
  private prisma: PrismaClient;
  private imapService: ImapService;

  constructor() {
    this.prisma = new PrismaClient();
    this.imapService = new ImapService();
  }

  async getAccounts(req: AuthRequest, res: Response): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({ error: 'User not authenticated' });
        return;
      }

      const accounts = await this.prisma.emailAccount.findMany({
        where: {
          userId: req.user.id,
          isActive: true
        },
        select: {
          id: true,
          email: true,
          displayName: true,
          imapHost: true,
          imapPort: true,
          imapSecure: true,
          isActive: true,
          lastSyncAt: true,
          createdAt: true,
          updatedAt: true
        },
        orderBy: { createdAt: 'desc' }
      });

      res.json({ accounts });
    } catch (error) {
      console.error('Get accounts error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  }

  async addAccount(req: AuthRequest, res: Response): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({ error: 'User not authenticated' });
        return;
      }

      // Get user's subscription info to check account limits
      const user = await this.prisma.user.findUnique({
        where: { id: req.user.id },
        select: {
          maxAccounts: true,
          planType: true,
          status: true,
          expiresAt: true
        }
      });

      if (!user) {
        res.status(401).json({ error: 'User not found' });
        return;
      }

      // Check if subscription is expired
      const now = new Date();
      const isExpired = user.expiresAt < now;
      const isSuspended = user.status === 'SUSPENDED';

      if (isExpired || isSuspended) {
        const message = isExpired 
          ? 'Suscripción vencida. Renueva para agregar nuevas cuentas.'
          : 'Suscripción suspendida. Contacta soporte.';
        
        res.status(402).json({ 
          error: 'Payment Required',
          message,
          planType: user.planType,
          status: user.status,
          expiresAt: user.expiresAt
        });
        return;
      }

      // Count current email accounts
      const accountCount = await this.prisma.emailAccount.count({
        where: {
          userId: req.user.id,
          isActive: true
        }
      });

      if (accountCount >= user.maxAccounts) {
        res.status(403).json({ 
          error: 'Límite de cuentas alcanzado',
          message: `Tu plan ${user.planType} permite máximo ${user.maxAccounts} cuentas de correo. Actualiza tu plan para agregar más.`,
          current: accountCount,
          max: user.maxAccounts,
          planType: user.planType
        });
        return;
      }

      const { 
        email, 
        displayName, 
        imapHost, 
        imapPort = 993, 
        imapSecure = true, 
        emailUser, 
        emailPass,
        smtpHost,
        smtpPort = 587,
        smtpSecure = true
      } = req.body;

      if (!email || !imapHost || !emailUser || !emailPass) {
        res.status(400).json({ error: 'Email, IMAP host, username, and password are required' });
        return;
      }

      const existingAccount = await this.prisma.emailAccount.findFirst({
        where: {
          userId: req.user.id,
          email
        }
      });

      if (existingAccount) {
        res.status(409).json({ error: 'Email account already exists' });
        return;
      }

      const encryptedPassword = EncryptionService.encrypt(emailPass);

      const account = await this.prisma.emailAccount.create({
        data: {
          userId: req.user.id,
          email,
          displayName,
          imapHost,
          imapPort,
          imapSecure,
          emailUser,
          emailPass: encryptedPassword,
          smtpHost,
          smtpPort,
          smtpSecure
        },
        select: {
          id: true,
          email: true,
          displayName: true,
          imapHost: true,
          imapPort: true,
          imapSecure: true,
          isActive: true,
          lastSyncAt: true,
          createdAt: true
        }
      });

      try {
        const emailAccount: EmailAccount = {
          id: account.id,
          email: account.email,
          imapHost: account.imapHost,
          imapPort: account.imapPort,
          imapSecure: account.imapSecure,
          emailUser: emailUser,
          emailPass: encryptedPassword,
          userId: req.user.id
        };

        await this.imapService.connectAccount(emailAccount);
        await this.imapService.startIdleMode(emailAccount);
        
        res.status(201).json({
          message: 'Email account added and connected successfully',
          account
        });
      } catch (imapError) {
        console.error('IMAP connection error:', imapError);
        res.status(201).json({
          message: 'Email account added but IMAP connection failed',
          account,
          warning: 'IMAP connection failed - please check credentials'
        });
      }
    } catch (error) {
      console.error('Add account error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  }

  async updateAccount(req: AuthRequest, res: Response): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({ error: 'User not authenticated' });
        return;
      }

      const { id } = req.params;
      const { displayName, isActive } = req.body;

      const account = await this.prisma.emailAccount.findFirst({
        where: {
          id,
          userId: req.user.id
        }
      });

      if (!account) {
        res.status(404).json({ error: 'Email account not found' });
        return;
      }

      const updatedAccount = await this.prisma.emailAccount.update({
        where: { id },
        data: {
          displayName,
          isActive
        },
        select: {
          id: true,
          email: true,
          displayName: true,
          imapHost: true,
          imapPort: true,
          imapSecure: true,
          isActive: true,
          lastSyncAt: true,
          updatedAt: true
        }
      });

      if (isActive === false) {
        await this.imapService.disconnectAccount(id);
      } else if (isActive === true && !account.isActive) {
        const emailAccount: EmailAccount = {
          id: account.id,
          email: account.email,
          imapHost: account.imapHost,
          imapPort: account.imapPort,
          imapSecure: account.imapSecure,
          emailUser: account.emailUser,
          emailPass: account.emailPass,
          userId: req.user.id
        };

        try {
          await this.imapService.connectAccount(emailAccount);
          await this.imapService.startIdleMode(emailAccount);
        } catch (imapError) {
          console.error('IMAP reconnection error:', imapError);
        }
      }

      res.json({
        message: 'Email account updated successfully',
        account: updatedAccount
      });
    } catch (error) {
      console.error('Update account error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  }

  async deleteAccount(req: AuthRequest, res: Response): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({ error: 'User not authenticated' });
        return;
      }

      const { id } = req.params;

      const account = await this.prisma.emailAccount.findFirst({
        where: {
          id,
          userId: req.user.id
        }
      });

      if (!account) {
        res.status(404).json({ error: 'Email account not found' });
        return;
      }

      await this.imapService.disconnectAccount(id);

      await this.prisma.emailAccount.delete({
        where: { id }
      });

      res.json({ message: 'Email account deleted successfully' });
    } catch (error) {
      console.error('Delete account error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  }

  async testConnection(req: AuthRequest, res: Response): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({ error: 'User not authenticated' });
        return;
      }

      const { id } = req.params;

      const account = await this.prisma.emailAccount.findFirst({
        where: {
          id,
          userId: req.user.id
        },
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
        res.status(404).json({ error: 'Email account not found' });
        return;
      }

      const isConnected = await this.imapService.testConnection(account);

      res.json({
        connected: isConnected,
        message: isConnected ? 'Connection successful' : 'Connection failed'
      });
    } catch (error) {
      console.error('Test connection error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  }

  async syncAccount(req: AuthRequest, res: Response): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({ error: 'User not authenticated' });
        return;
      }

      const { id } = req.params;
      const { limit = 50 } = req.query;

      const account = await this.prisma.emailAccount.findFirst({
        where: {
          id,
          userId: req.user.id,
          isActive: true
        }
      });

      if (!account) {
        res.status(404).json({ error: 'Email account not found or inactive' });
        return;
      }

      const emailAccount: EmailAccount = {
        id: account.id,
        email: account.email,
        imapHost: account.imapHost,
        imapPort: account.imapPort,
        imapSecure: account.imapSecure,
        emailUser: account.emailUser,
        emailPass: account.emailPass,
        userId: req.user.id
      };

      await this.imapService.syncEmails(emailAccount, Number(limit));

      res.json({ message: 'Email sync completed successfully' });
    } catch (error) {
      console.error('Sync account error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  }
}
