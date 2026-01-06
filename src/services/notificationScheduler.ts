import cron from 'node-cron';
import { prisma } from '../lib/prisma';
import { notificationService } from '../services/notificationService';

export class NotificationScheduler {
  private static instance: NotificationScheduler;

  private constructor() {
    this.initializeCronJobs();
  }

  public static getInstance(): NotificationScheduler {
    if (!NotificationScheduler.instance) {
      NotificationScheduler.instance = new NotificationScheduler();
    }
    return NotificationScheduler.instance;
  }

  private initializeCronJobs(): void {
    console.log('📅 Initializing notification scheduler...');

    // Daily job at 9:00 AM to check for expiring subscriptions
    cron.schedule('0 9 * * *', async () => {
      console.log('🔔 Running daily subscription check...');
      await this.checkExpiringSubscriptions();
    }, {
      timezone: 'America/Mexico_City'
    });

    console.log('✅ Notification scheduler initialized');
  }

  private async checkExpiringSubscriptions(): Promise<void> {
    try {
      const now = new Date();
      
      // Check for subscriptions expiring in 7 days
      const sevenDaysFromNow = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
      const eightDaysFromNow = new Date(now.getTime() + 8 * 24 * 60 * 60 * 1000);
      
      const expiringIn7Days = await prisma.user.findMany({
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

      // Check for subscriptions expiring in 24 hours
      const twentyFourHoursFromNow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
      const twentyFiveHoursFromNow = new Date(now.getTime() + 25 * 60 * 60 * 1000);
      
      const expiringIn24Hours = await prisma.user.findMany({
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

      // Check for subscriptions that expired yesterday
      const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
      
      const expiredYesterday = await prisma.user.findMany({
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

      // Send notifications
      await this.sendRenewalNotifications('7days', expiringIn7Days);
      await this.sendRenewalNotifications('24hours', expiringIn24Hours);
      await this.sendRenewalNotifications('expired', expiredYesterday);

      // Update expired users status
      if (expiredYesterday.length > 0) {
        await prisma.user.updateMany({
          where: {
            id: { in: expiredYesterday.map(u => u.id) }
          },
          data: { status: 'EXPIRED' }
        });
      }

      console.log(`📧 Daily check completed:`, {
        expiringIn7Days: expiringIn7Days.length,
        expiringIn24Hours: expiringIn24Hours.length,
        expiredYesterday: expiredYesterday.length
      });

    } catch (error) {
      console.error('❌ Error in daily subscription check:', error);
    }
  }

  private async sendRenewalNotifications(type: string, users: any[]): Promise<void> {
    let message = '';
    
    switch (type) {
      case '7days':
        message = 'Tu plan Waliex vence en una semana. ¡No pierdas el acceso a tus herramientas!';
        break;
      case '24hours':
        message = 'Mañana vence tu plan. Renueva ahora para evitar interrupciones.';
        break;
      case 'expired':
        message = 'Tu plan ha caducado. Seguirás recibiendo avisos de correos nuevos, pero para leerlos debes renovar.';
        break;
    }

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

    console.log(`📧 Sent ${sentCount} ${type} renewal notifications, ${failedCount} failed`);
  }

  // Manual trigger for testing
  public async triggerDailyCheck(): Promise<void> {
    console.log('🔔 Manually triggering daily subscription check...');
    await this.checkExpiringSubscriptions();
  }
}

// Initialize scheduler when module is imported
const scheduler = NotificationScheduler.getInstance();
