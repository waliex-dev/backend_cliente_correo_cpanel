import { Router } from 'express';
import { EmailController } from '../controllers/emailController';
import { AuthService } from '../services/auth';

const router = Router();
const emailController = new EmailController();

router.use(AuthService.authenticateToken.bind(AuthService));

router.get('/', emailController.getEmails.bind(emailController));
router.get('/:id', emailController.getEmailById.bind(emailController));
router.get('/:id/full', emailController.getEmailByIdFull.bind(emailController));
router.post('/send', emailController.sendEmail.bind(emailController));
router.patch('/:id/read', emailController.markAsRead.bind(emailController));
router.patch('/:id/star', emailController.toggleStar.bind(emailController));
router.delete('/:id', emailController.deleteEmail.bind(emailController));

export { router as emailRoutes };
