import { Router } from 'express';
import { AuthController } from '../controllers/authController';
import { AuthService } from '../services/auth';

const router = Router();
const authController = new AuthController();

router.post('/register', authController.register.bind(authController));
router.post('/login', authController.login.bind(authController));
router.post('/logout', authController.logout.bind(authController));
router.get('/me', AuthService.authenticateToken.bind(AuthService), authController.getProfile.bind(authController));

export { router as authRoutes };
