import { Router } from 'express';
import { AdminController } from '../controllers/adminController';
import { AuthService } from '../services/auth';
import { isAdmin } from '../middlewares/isAdmin';

const router = Router();
const adminController = new AdminController();

// All admin routes require authentication and admin role
router.use(AuthService.authenticateToken.bind(AuthService));
router.use(isAdmin);

// Update user subscription
router.patch('/users/:id/subscription', adminController.updateSubscription.bind(adminController));

// Get all users with pagination and filters
router.get('/users', adminController.getUsers.bind(adminController));

// Get user statistics
router.get('/stats/users', adminController.getUserStats.bind(adminController));

// Send renewal notifications
router.post('/notifications/renewal', adminController.sendRenewalNotifications.bind(adminController));

export default router;
