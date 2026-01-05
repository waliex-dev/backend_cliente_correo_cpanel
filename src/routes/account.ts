import { Router } from 'express';
import { AccountController } from '../controllers/accountController';
import { AuthService } from '../services/auth';

const router = Router();
const accountController = new AccountController();

router.use(AuthService.authenticateToken.bind(AuthService));

router.get('/', accountController.getAccounts.bind(accountController));
router.post('/', accountController.addAccount.bind(accountController));
router.put('/:id', accountController.updateAccount.bind(accountController));
router.delete('/:id', accountController.deleteAccount.bind(accountController));
router.post('/:id/test-connection', accountController.testConnection.bind(accountController));
router.post('/:id/sync', accountController.syncAccount.bind(accountController));

export { router as accountRoutes };

