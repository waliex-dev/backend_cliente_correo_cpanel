import * as admin from 'firebase-admin';
import { prisma } from '../lib/prisma';
import * as fs from 'fs';
import * as path from 'path';

// Firebase credentials interface
interface FirebaseCredentials {
  project_id: string;
  client_email: string;
  private_key: string;
}

export class NotificationService {
  private static instance: NotificationService;
  private fcm!: admin.messaging.Messaging;

  private constructor() {
    this.initializeFirebase();
  }

  public static getInstance(): NotificationService {
    if (!NotificationService.instance) {
      NotificationService.instance = new NotificationService();
    }
    return NotificationService.instance;
  }

  private initializeFirebase(): void {
    try {
      // Check if Firebase is already initialized
      if (admin.apps.length > 0) {
        this.fcm = admin.messaging();
        return;
      }

      // Try to load credentials from file first
      let credentials: FirebaseCredentials;

      const credentialsPath = process.env.GOOGLE_APPLICATION_CREDENTIALS || 
        path.join(process.cwd(), 'src/config/firebase-service-account.json');

      try {
        const credentialsFile = fs.readFileSync(credentialsPath, 'utf8');
        credentials = JSON.parse(credentialsFile);
        console.log('✅ Firebase credentials loaded from file:', credentialsPath);
      } catch (fileError) {
        console.warn('⚠️ Could not load Firebase credentials from file:', fileError);
        
        // Fallback to environment variables
        credentials = {
          project_id: process.env.FIREBASE_PROJECT_ID || '',
          client_email: process.env.FIREBASE_CLIENT_EMAIL || '',
          private_key: process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, '\n') || ''
        };

        if (!credentials.project_id || !credentials.client_email || !credentials.private_key) {
          console.warn('⚠️ Firebase credentials not found in environment variables');
          return;
        }

        console.log('✅ Firebase credentials loaded from environment variables');
      }

      // Validate credentials
      if (!credentials.project_id || !credentials.client_email || !credentials.private_key) {
        console.error('❌ Invalid Firebase credentials: missing required fields');
        return;
      }

      // Initialize Firebase Admin SDK
      admin.initializeApp({
        credential: admin.credential.cert({
          projectId: credentials.project_id,
          clientEmail: credentials.client_email,
          privateKey: credentials.private_key
        }),
        projectId: credentials.project_id
      });

      this.fcm = admin.messaging();
      console.log('✅ Firebase Admin SDK initialized successfully');
    } catch (error) {
      console.error('❌ Failed to initialize Firebase:', error);
      throw error;
    }
  }

  /**
   * Send push notification for new email
   */
  async sendNewEmailNotification(
    userId: string,
    emailData: {
      id: string;
      subject: string;
      from: string;
      accountId: string;
    }
  ): Promise<void> {
    try {
      // Get active device tokens for user
      const deviceTokens = await prisma.deviceToken.findMany({
        where: {
          userId,
          isActive: true
        },
        select: {
          token: true,
          deviceType: true
        }
      });

      if (deviceTokens.length === 0) {
        console.log(`📱 No active device tokens found for user: ${userId}`);
        return;
      }

      // Create professional payload
      const payload = {
        notification: {
          title: emailData.from || 'Nuevo correo',
          body: emailData.subject || 'Sin asunto'
        },
        data: {
          emailId: emailData.id,
          accountId: emailData.accountId,
          click_action: 'FLUTTER_NOTIFICATION_CLICK',
          type: 'new_email',
          timestamp: Date.now().toString()
        },
        android: {
          priority: 'high',
          notification: {
            channelId: 'new_email_channel',
            priority: 'high',
            defaultSound: true,
            defaultVibrateTimings: true
          }
        },
        apns: {
          payload: {
            aps: {
              sound: 'default',
              badge: 1,
              contentAvailable: true
            }
          }
        },
        webpush: {
          headers: {
            Urgency: 'high'
          },
          notification: {
            icon: '/favicon.ico',
            badge: '/favicon.ico',
            vibrate: [200, 100, 200]
          }
        }
      };

      // Send to all devices
      const tokens = deviceTokens.map(dt => dt.token);
      const results = await this.sendToMultipleDevices(tokens, payload);

      // Handle invalid tokens
      await this.handleInvalidTokens(results.results, tokens);

      console.log(`📧 Push notification sent to ${results.successCount} devices for email: ${emailData.subject}`);
    } catch (error) {
      console.error('❌ Error sending push notification:', error);
    }
  }

  /**
   * Send message to multiple devices with proper error handling
   */
  private async sendToMultipleDevices(
    tokens: string[],
    payload: any
  ): Promise<{ successCount: number; failureCount: number; results: any[] }> {
    try {
      // Split tokens into chunks of 500 (FCM limit)
      const chunks = this.chunkArray(tokens, 500);
      let successCount = 0;
      let failureCount = 0;
      const allResults: any[] = [];

      for (const chunk of chunks) {
        // Send to each token individually for better error handling
        const promises = chunk.map(async (token) => {
          try {
            const messagePayload = { ...payload, token };
            await this.fcm.send(messagePayload);
            return { success: true };
          } catch (error: any) {
            return { 
              success: false, 
              error: {
                code: error.code || 'UNKNOWN',
                message: error.message
              }
            };
          }
        });

        const chunkResults = await Promise.all(promises);
        
        chunkResults.forEach((result) => {
          if (result.success) {
            successCount++;
          } else {
            failureCount++;
          }
        });
        
        allResults.push(...chunkResults);

        // Add delay between chunks to avoid rate limiting
        if (chunks.indexOf(chunk) < chunks.length - 1) {
          await new Promise(resolve => setTimeout(resolve, 100));
        }
      }

      return {
        successCount,
        failureCount,
        results: allResults
      };
    } catch (error) {
      console.error('❌ Error in sendToMultipleDevices:', error);
      throw error;
    }
  }

  /**
   * Handle invalid tokens by removing them from database
   */
  private async handleInvalidTokens(
    results: any[],
    tokens: string[]
  ): Promise<void> {
    const invalidTokens: string[] = [];

    results.forEach((result, index) => {
      if (!result.success) {
        const error = result.error;
        
        // Check for invalid token errors
        if (
          error?.code === 'messaging/registration-token-not-registered' ||
          error?.code === 'messaging/invalid-registration-token' ||
          error?.code === 'UNREGISTERED' ||
          error?.code === 'INVALID'
        ) {
          invalidTokens.push(tokens[index]);
        }
      }
    });

    if (invalidTokens.length > 0) {
      console.log(`🗑️ Removing ${invalidTokens.length} invalid tokens from database`);
      
      await prisma.deviceToken.updateMany({
        where: {
          token: {
            in: invalidTokens
          }
        },
        data: {
          isActive: false
        }
      });

      console.log(`✅ Invalid tokens deactivated successfully`);
    }
  }

  /**
   * Prevent duplicate notifications using simple cache
   */
  private static notificationCache = new Map<string, number>();
  private static readonly CACHE_TTL = 30000; // 30 seconds

  private shouldSendNotification(emailId: string): boolean {
    const now = Date.now();
    const lastSent = NotificationService.notificationCache.get(emailId);
    
    if (lastSent && (now - lastSent) < NotificationService.CACHE_TTL) {
      return false; // Skip duplicate notification
    }
    
    NotificationService.notificationCache.set(emailId, now);
    return true;
  }

  /**
   * Public method to send notification with duplicate prevention
   */
  async sendEmailNotification(
    userId: string,
    emailData: {
      id: string;
      subject: string;
      from: string;
      accountId: string;
    }
  ): Promise<void> {
    // Prevent duplicate notifications
    if (!this.shouldSendNotification(emailData.id)) {
      console.log(`🔄 Skipping duplicate notification for email: ${emailData.id}`);
      return;
    }

    await this.sendNewEmailNotification(userId, emailData);
  }

  /**
   * Utility to split array into chunks
   */
  private chunkArray<T>(array: T[], chunkSize: number): T[][] {
    const chunks: T[][] = [];
    for (let i = 0; i < array.length; i += chunkSize) {
      chunks.push(array.slice(i, i + chunkSize));
    }
    return chunks;
  }

  /**
   * Add new device token for user
   */
  async addDeviceToken(
    userId: string,
    token: string,
    deviceType: 'android' | 'ios' | 'web'
  ): Promise<void> {
    try {
      await prisma.deviceToken.upsert({
        where: { token },
        update: {
          userId,
          deviceType,
          isActive: true,
          updatedAt: new Date()
        },
        create: {
          userId,
          token,
          deviceType,
          isActive: true
        }
      });

      console.log(`📱 Device token added/updated for user: ${userId}, device: ${deviceType}`);
    } catch (error) {
      console.error('❌ Error adding device token:', error);
      throw error;
    }
  }

  /**
   * Remove device token
   */
  async removeDeviceToken(token: string): Promise<void> {
    try {
      await prisma.deviceToken.update({
        where: { token },
        data: { isActive: false }
      });

      console.log(`🗑️ Device token deactivated: ${token}`);
    } catch (error) {
      console.error('❌ Error removing device token:', error);
      throw error;
    }
  }
}

// Export singleton instance
export const notificationService = NotificationService.getInstance();
