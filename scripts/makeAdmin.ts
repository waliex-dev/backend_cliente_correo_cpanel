import { PrismaClient } from '@prisma/client';
import jwt, { SignOptions } from 'jsonwebtoken';

const prisma = new PrismaClient();

async function makeAdmin() {
  try {
    const email = 'test@example.com'; // Changed to existing user
    
    // Check if user exists
    const user = await prisma.user.findUnique({
      where: { email }
    });

    if (!user) {
      console.log(`❌ User ${email} not found`);
      console.log(`\n📋 Available users:`);
      
      // List all users
      const users = await prisma.user.findMany({
        select: {
          id: true,
          email: true,
          planType: true,
          status: true,
          expiresAt: true
        }
      });
      
      users.forEach(u => {
        console.log(`  - ${u.email} (${u.planType} - ${u.status})`);
      });
      
      return;
    }

    console.log(`✅ Found user: ${user.email} (ID: ${user.id})`);
    console.log(`📊 Current subscription: ${user.planType} - ${user.status}`);
    console.log(`📅 Expires: ${user.expiresAt}`);

    // For now, any authenticated user can access admin routes
    // The system doesn't have role-based access control yet
    console.log(`\n🔓 Current System: Any authenticated user can access admin routes`);
    console.log(`🔑 To use admin.http: Use any valid JWT token from your app`);
    
    // Generate a new token for this user
    const JWT_SECRET = process.env.JWT_SECRET || 'fallback-secret';
    const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '7d';
    
    const token = jwt.sign(
      { id: user.id, email: user.email },
      JWT_SECRET,
      { expiresIn: JWT_EXPIRES_IN } as SignOptions
    );

    console.log(`\n🎫 New JWT Token for ${email}:`);
    console.log(token);
    
    console.log(`\n📝 Update your admin.http file with:`);
    console.log(`@adminToken = ${token}`);

  } catch (error) {
    console.error('❌ Error:', error);
  } finally {
    await prisma.$disconnect();
  }
}

makeAdmin();
