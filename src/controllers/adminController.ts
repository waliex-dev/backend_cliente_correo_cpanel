import { Request, Response } from 'express';
import { PrismaClient } from '@prisma/client';
import { AuthRequest } from '../middlewares/errorHandler';
import { PlanType, SubscriptionStatus } from '../middlewares/subscription';

// Define enum values for validation
const PLAN_TYPES = ['FREEMIUM', 'EMPRENDEDOR', 'PRO'] as const;
const SUBSCRIPTION_STATUSES = ['ACTIVE', 'EXPIRED', 'SUSPENDED'] as const;

export class AdminController {
  private prisma: PrismaClient;

  constructor() {
    this.prisma = new PrismaClient();
  }

  async updateSubscription(req: AuthRequest, res: Response): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({ error: 'No autenticado' });
        return;
      }

      const { id } = req.params;
      const { planType, maxAccounts, expiresAt, status, externalId } = req.body;

      // Validate input
      if (!PLAN_TYPES.includes(planType)) {
        res.status(400).json({ error: 'planType inválido' });
        return;
      }

      if (!SUBSCRIPTION_STATUSES.includes(status)) {
        res.status(400).json({ error: 'status inválido' });
        return;
      }

      if (!maxAccounts || maxAccounts < 1) {
        res.status(400).json({ error: 'maxAccounts debe ser mayor a 0' });
        return;
      }

      if (!expiresAt || !new Date(expiresAt).getTime() || isNaN(new Date(expiresAt).getTime())) {
        res.status(400).json({ error: 'expiresAt debe ser una fecha válida' });
        return;
      }

      // Get user before update
      const userBefore = await this.prisma.user.findUnique({
        where: { id },
        select: {
          id: true,
          email: true,
          planType: true,
          status: true,
          maxAccounts: true,
          expiresAt: true
        }
      });

      if (!userBefore) {
        res.status(404).json({ error: 'Usuario no encontrado' });
        return;
      }

      // Update user subscription
      const updatedUser = await this.prisma.user.update({
        where: { id },
        data: {
          planType,
          status,
          maxAccounts,
          expiresAt: new Date(expiresAt),
          externalId: externalId || null
        },
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
          planType: true,
          status: true,
          maxAccounts: true,
          expiresAt: true,
          externalId: true,
          createdAt: true,
          updatedAt: true
        }
      });

      // Log the change
      console.log(`🔧 Admin ${req.user.id} updated subscription for user ${id}:`, {
        before: userBefore,
        after: {
          planType: updatedUser.planType,
          status: updatedUser.status,
          maxAccounts: updatedUser.maxAccounts,
          expiresAt: updatedUser.expiresAt
        }
      });

      res.json({
        message: 'Suscripción actualizada exitosamente',
        user: updatedUser,
        changes: {
          planType: userBefore.planType !== updatedUser.planType,
          status: userBefore.status !== updatedUser.status,
          maxAccounts: userBefore.maxAccounts !== updatedUser.maxAccounts,
          expiresAt: userBefore.expiresAt !== updatedUser.expiresAt
        }
      });
    } catch (error) {
      console.error('Update subscription error:', error);
      res.status(500).json({ error: 'Error interno del servidor' });
    }
  }

  async getUsers(req: AuthRequest, res: Response): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({ error: 'No autenticado' });
        return;
      }

      const { page = 1, limit = 20, planType, status, search } = req.query;
      const skip = (Number(page) - 1) * Number(limit);

      const where: any = {};

      if (planType) {
        where.planType = planType;
      }

      if (status) {
        where.status = status;
      }

      if (search) {
        where.OR = [
          { email: { contains: search as string, mode: 'insensitive' } },
          { firstName: { contains: search as string, mode: 'insensitive' } },
          { lastName: { contains: search as string, mode: 'insensitive' } }
        ];
      }

      const [users, total] = await Promise.all([
        this.prisma.user.findMany({
          where,
          select: {
            id: true,
            email: true,
            firstName: true,
            lastName: true,
            planType: true,
            status: true,
            maxAccounts: true,
            expiresAt: true,
            externalId: true,
            isActive: true,
            createdAt: true,
            updatedAt: true,
            _count: {
              select: {
                emailAccounts: {
                  where: { isActive: true }
                }
              }
            }
          },
          orderBy: [
            { status: 'desc' },
            { expiresAt: 'asc' },
            { createdAt: 'desc' }
          ],
          skip,
          take: Number(limit)
        }),
        this.prisma.user.count({ where })
      ]);

      res.json({
        users,
        pagination: {
          page: Number(page),
          limit: Number(limit),
          total,
          pages: Math.ceil(total / Number(limit))
        }
      });
    } catch (error) {
      console.error('Get users error:', error);
      res.status(500).json({ error: 'Error interno del servidor' });
    }
  }

  async getUserStats(req: AuthRequest, res: Response): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({ error: 'No autenticado' });
        return;
      }

      const [
        totalUsers,
        activeUsers,
        expiredUsers,
        suspendedUsers,
        planStats,
        expiringSoon,
        expiredLast30Days
      ] = await Promise.all([
        // Total users
        this.prisma.user.count(),
        
        // Active users
        this.prisma.user.count({
          where: { status: 'ACTIVE' }
        }),
        
        // Expired users
        this.prisma.user.count({
          where: { status: 'EXPIRED' }
        }),
        
        // Suspended users
        this.prisma.user.count({
          where: { status: 'SUSPENDED' }
        }),
        
        // Plan distribution
        this.prisma.user.groupBy({
          by: ['planType'],
          _count: true
        }),
        
        // Expiring in next 7 days
        this.prisma.user.count({
          where: {
            status: 'ACTIVE',
            expiresAt: {
              lte: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
              gt: new Date()
            }
          }
        }),
        
        // Expired in last 30 days
        this.prisma.user.count({
          where: {
            status: 'EXPIRED',
            expiresAt: {
              gte: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
            }
          }
        })
      ]);

      res.json({
        totalUsers,
        activeUsers,
        expiredUsers,
        suspendedUsers,
        planStats: planStats.reduce((acc, stat) => {
          acc[stat.planType] = stat._count;
          return acc;
        }, {} as Record<string, number>),
        expiringSoon,
        expiredLast30Days,
        churnRate: totalUsers > 0 ? (expiredUsers / totalUsers * 100).toFixed(2) : '0'
      });
    } catch (error) {
      console.error('Get user stats error:', error);
      res.status(500).json({ error: 'Error interno del servidor' });
    }
  }

  async sendRenewalNotifications(req: AuthRequest, res: Response): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({ error: 'No autenticado' });
        return;
      }

      const { type } = req.body; // '7days', '24hours', 'expired'

      let users: any[] = [];
      let message = '';

      const now = new Date();

      switch (type) {
        case '7days':
          const sevenDaysFromNow = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
          const eightDaysFromNow = new Date(now.getTime() + 8 * 24 * 60 * 60 * 1000);
          
          users = await this.prisma.user.findMany({
            where: {
              status: 'ACTIVE',
              expiresAt: {
                gte: sevenDaysFromNow,
                lt: eightDaysFromNow
              }
            },
            select: {
              id: true,
              email: true,
              firstName: true,
              expiresAt: true
            }
          });
          message = 'Tu plan Waliex vence en una semana. ¡No pierdas el acceso a tus herramientas!';
          break;

        case '24hours':
          const twentyFourHoursFromNow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
          const twentyFiveHoursFromNow = new Date(now.getTime() + 25 * 60 * 60 * 1000);
          
          users = await this.prisma.user.findMany({
            where: {
              status: 'ACTIVE',
              expiresAt: {
                gte: twentyFourHoursFromNow,
                lt: twentyFiveHoursFromNow
              }
            },
            select: {
              id: true,
              email: true,
              firstName: true,
              expiresAt: true
            }
          });
          message = 'Mañana vence tu plan. Renueva ahora para evitar interrupciones.';
          break;

        case 'expired':
          const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
          
          users = await this.prisma.user.findMany({
            where: {
              status: 'ACTIVE',
              expiresAt: {
                lt: yesterday
              }
            },
            select: {
              id: true,
              email: true,
              firstName: true,
              expiresAt: true
            }
          });
          message = 'Tu plan ha caducado. Seguirás recibiendo avisos de correos nuevos, pero para leerlos debes renovar.';
          
          // Update status to EXPIRED for these users
          await this.prisma.user.updateMany({
            where: {
              id: { in: users.map(u => u.id) }
            },
            data: { status: 'EXPIRED' }
          });
          break;

        default:
          res.status(400).json({ error: 'Tipo de notificación inválido' });
          return;
      }

      // Import notificationService dynamically to avoid circular dependency
      const { notificationService } = await import('../services/notificationService');

      let sentCount = 0;
      let failedCount = 0;

      for (const user of users) {
        try {
          await notificationService.sendEmailNotification(user.id, {
            id: `renewal-${type}-${user.id}`,
            subject: 'Recordatorio de Renovación - Waliex',
            from: 'noreply@waliex.com',
            accountId: ''
          });
          sentCount++;
        } catch (error) {
          console.error(`Failed to send renewal notification to ${user.email}:`, error);
          failedCount++;
        }
      }

      console.log(`📧 Sent ${sentCount} renewal notifications (${type}), ${failedCount} failed`);

      res.json({
        message: `Notificaciones de renovación enviadas`,
        type,
        sentCount,
        failedCount,
        totalUsers: users.length
      });
    } catch (error) {
      console.error('Send renewal notifications error:', error);
      res.status(500).json({ error: 'Error interno del servidor' });
    }
  }
}
