import { Request, Response } from 'express';
import { AuthRequest } from '../middlewares/errorHandler';
import { notificationService } from '../services/notificationService';

export class NotificationController {
  /**
   * Add device token for user
   */
  async addDeviceToken(req: AuthRequest, res: Response): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({ error: 'User not authenticated' });
        return;
      }

      const { token, deviceType } = req.body;

      if (!token || !deviceType) {
        res.status(400).json({ error: 'Token and deviceType are required' });
        return;
      }

      if (!['android', 'ios', 'web'].includes(deviceType)) {
        res.status(400).json({ error: 'Invalid deviceType. Must be: android, ios, or web' });
        return;
      }

      await notificationService.addDeviceToken(req.user.id, token, deviceType);

      res.json({ message: 'Device token added successfully' });
    } catch (error) {
      console.error('Add device token error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  }

  /**
   * Remove device token
   */
  async removeDeviceToken(req: AuthRequest, res: Response): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({ error: 'User not authenticated' });
        return;
      }

      const { token } = req.body;

      if (!token) {
        res.status(400).json({ error: 'Token is required' });
        return;
      }

      await notificationService.removeDeviceToken(token);

      res.json({ message: 'Device token removed successfully' });
    } catch (error) {
      console.error('Remove device token error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  }

  /**
   * Get user's device tokens
   */
  async getDeviceTokens(req: AuthRequest, res: Response): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({ error: 'User not authenticated' });
        return;
      }

      const { prisma } = await import('../lib/prisma');

      const deviceTokens = await prisma.deviceToken.findMany({
        where: {
          userId: req.user.id,
          isActive: true
        },
        select: {
          id: true,
          deviceType: true,
          createdAt: true,
          updatedAt: true
          // Note: Don't return the actual token for security
        },
        orderBy: { createdAt: 'desc' }
      });

      res.json({ deviceTokens });
    } catch (error) {
      console.error('Get device tokens error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  }

  /**
   * Test push notification
   */
  async testNotification(req: AuthRequest, res: Response): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({ error: 'User not authenticated' });
        return;
      }

      const { title, message } = req.body;

      // Send test notification
      await notificationService.sendEmailNotification(req.user.id, {
        id: 'test-email-id',
        subject: title || 'Test Notification',
        from: 'Test Sender',
        accountId: 'test-account-id'
      });

      res.json({ message: 'Test notification sent successfully' });
    } catch (error) {
      console.error('Test notification error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  }
}
