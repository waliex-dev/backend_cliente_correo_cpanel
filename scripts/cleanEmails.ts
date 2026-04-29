import { PrismaClient } from '@prisma/client';
import { prisma } from '../src/lib/prisma';

async function cleanEmails() {
  console.log('🧹 Starting email cleanup...');
  
  try {
    // Count emails before deletion
    const emailCount = await prisma.email.count();
    const attachmentCount = await prisma.attachment.count();
    
    console.log(`📊 Found ${emailCount} emails and ${attachmentCount} attachments`);
    
    if (emailCount === 0) {
      console.log('✅ No emails to clean up');
      return;
    }
    
    // Confirm deletion
    console.log('⚠️  WARNING: This will delete ALL emails and attachments!');
    console.log('🔄 Proceeding in 3 seconds...');
    
    await new Promise(resolve => setTimeout(resolve, 3000));
    
    // Delete all attachments first (foreign key constraint)
    const deletedAttachments = await prisma.attachment.deleteMany({});
    console.log(`🗑️  Deleted ${deletedAttachments.count} attachments`);
    
    // Delete all emails
    const deletedEmails = await prisma.email.deleteMany({});
    console.log(`🗑️  Deleted ${deletedEmails.count} emails`);
    
    console.log('✅ Email cleanup completed successfully!');
    console.log('📧 Emails will be re-synced from IMAP on next connection');
    
  } catch (error) {
    console.error('❌ Error during cleanup:', error);
    throw error;
  }
}

// Run if called directly
if (require.main === module) {
  cleanEmails()
    .then(() => {
      console.log('🎉 Cleanup finished');
      process.exit(0);
    })
    .catch((error) => {
      console.error('💥 Cleanup failed:', error);
      process.exit(1);
    });
}

export { cleanEmails };
