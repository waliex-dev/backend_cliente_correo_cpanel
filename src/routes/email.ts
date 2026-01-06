import { Router } from 'express';
import { EmailController } from '../controllers/emailController';
import { AuthService } from '../services/auth';
import { paywallMiddleware, sendEmailPaywall } from '../middlewares/paywall';

const router = Router();
const emailController = new EmailController();

router.use(AuthService.authenticateToken.bind(AuthService));

// GET /api/email/ - List emails (allowed for expired users)
router.get('/', emailController.getEmails.bind(emailController));

// GET /api/email/:id - Get email (lazy loading - allowed for expired users)
router.get('/:id', emailController.getEmailById.bind(emailController));

// GET /api/email/:id/full - Get full email content (BLOCKED for expired users)
router.get('/:id/full', paywallMiddleware, emailController.getEmailByIdFull.bind(emailController));

// POST /api/email/send - Send email (BLOCKED for expired users)
router.post('/send', sendEmailPaywall, emailController.sendEmail.bind(emailController));

router.patch('/:id/read', emailController.markAsRead.bind(emailController));
router.patch('/:id/star', emailController.toggleStar.bind(emailController));
router.delete('/:id', emailController.deleteEmail.bind(emailController));

export { router as emailRoutes };
