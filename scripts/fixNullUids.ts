import { prisma } from '../src/lib/prisma';
import { ImapFlow } from 'imapflow';
import { EncryptionService } from '../src/utils/encryption';

async function fixNullUids() {
  try {
    console.log('🔧 Buscando correos con UID null...');
    
    // Find all emails with null UID
    const emailsWithNullUid = await prisma.email.findMany({
      where: {
        uid: null
      },
      include: {
        account: true
      },
      take: 50 // Limit to avoid overwhelming
    });

    console.log(`📧 Encontrados ${emailsWithNullUid.length} correos con UID null`);

    if (emailsWithNullUid.length === 0) {
      console.log('✅ No hay correos con UID null');
      return;
    }

    for (const email of emailsWithNullUid) {
      try {
        console.log(`🔍 Procesando email: ${email.id} - ${email.messageId}`);
        console.log(`📧 Cuenta: ${email.account.email}`);

        // Create direct IMAP connection for this account with decrypted password
        const decryptedPassword = EncryptionService.decrypt(email.account.emailPass);
        
        const client = new ImapFlow({
          host: email.account.imapHost,
          port: email.account.imapPort,
          secure: email.account.imapSecure,
          auth: {
            user: email.account.emailUser,
            pass: decryptedPassword
          }
        });

        try {
          await client.connect();
          console.log(`✅ Conectado a IMAP para ${email.account.email}`);
          
          // Select INBOX before fetching
          await client.mailboxOpen('INBOX');
          console.log(`📂 INBOX seleccionada para ${email.account.email}`);

          // Use fallback method that works: fetch recent messages and find matching
          try {
            console.log(`🔄 Buscando en últimos mensajes para ${email.id}`);
            
            const status = await client.status('INBOX', { messages: true });
            const totalMessages = status.messages || 0;
            const startRange = Math.max(1, totalMessages - 50);
            
            console.log(`📊 Total mensajes: ${totalMessages}, buscando desde: ${startRange}`);
            
            const recentMessages = [];
            const iterator = client.fetch(`${startRange}:*`, { envelope: true }, { uid: true });
            
            for await (const msg of iterator) {
              recentMessages.push(msg);
            }

            console.log(`📧 Descargados ${recentMessages.length} mensajes recientes`);

            const matchingMessage = recentMessages.find(msg => 
              msg.envelope && msg.envelope.messageId === email.messageId
            );

            if (matchingMessage && matchingMessage.uid) {
              const foundUid = matchingMessage.uid;
              console.log(`✅ UID encontrado para email ${email.id}: ${foundUid}`);

              await prisma.email.update({
                where: { id: email.id },
                data: { uid: foundUid }
              });

              console.log(`✅ Actualizado email ${email.id} con UID ${foundUid}`);
            } else {
              console.log(`❌ No se encontró UID para email ${email.id}`);
              console.log(`🔍 Buscando messageId: ${email.messageId}`);
              console.log(`🔍 MessageIds encontrados:`, recentMessages.map(m => m.envelope?.messageId).slice(0, 5));
            }
          } catch (fetchError) {
            console.error(`❌ Error buscando mensajes para email ${email.id}:`, fetchError);
            
            // Fallback: try fetching recent messages
            try {
              console.log(`🔄 Usando fallback: buscando en últimos mensajes para ${email.id}`);
              
              const status = await client.status('INBOX', { messages: true });
              const totalMessages = status.messages || 0;
              const startRange = Math.max(1, totalMessages - 50);
              
              const recentMessages = [];
              const iterator = client.fetch(`${startRange}:*`, { envelope: true }, { uid: true });
              
              for await (const msg of iterator) {
                recentMessages.push(msg);
              }

              const matchingMessage = recentMessages.find(msg => 
                msg.envelope && msg.envelope.messageId === email.messageId
              );

              if (matchingMessage && matchingMessage.uid) {
                const foundUid = matchingMessage.uid;
                console.log(`✅ UID encontrado por fallback para email ${email.id}: ${foundUid}`);

                await prisma.email.update({
                  where: { id: email.id },
                  data: { uid: foundUid }
                });

                console.log(`✅ Actualizado email ${email.id} con UID ${foundUid} (fallback)`);
              } else {
                console.log(`❌ No se encontró UID ni por fallback para email ${email.id}`);
              }
            } catch (fallbackError) {
              console.error(`❌ Error en fallback para email ${email.id}:`, fallbackError);
            }
          }

        } finally {
          await client.close();
          console.log(`🔌 Desconectado de IMAP para ${email.account.email}`);
        }

      } catch (error) {
        console.error(`❌ Error procesando email ${email.id}:`, error);
      }
    }

    console.log('✅ Proceso de corrección de UIDs completado');

  } catch (error) {
    console.error('❌ Error general en fixNullUids:', error);
  } finally {
    await prisma.$disconnect();
  }
}

// Run the function
fixNullUids().catch(console.error);
