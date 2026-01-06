import { Router } from 'express';
import { NotificationController } from '../controllers/notificationController';
import { AuthService } from '../services/auth';

const router = Router();
const notificationController = new NotificationController();

router.use(AuthService.authenticateToken.bind(AuthService));

router.post('/token/add', notificationController.addDeviceToken.bind(notificationController));
router.post('/token/remove', notificationController.removeDeviceToken.bind(notificationController));
router.get('/tokens', notificationController.getDeviceTokens.bind(notificationController));
router.post('/test', notificationController.testNotification.bind(notificationController));

export { router as notificationRoutes };
