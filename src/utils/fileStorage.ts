import * as fs from 'fs/promises';
import * as path from 'path';

export class FileStorageService {
  private static readonly UPLOADS_DIR = path.join(process.cwd(), 'uploads');
  private static readonly ATTACHMENTS_DIR = path.join(FileStorageService.UPLOADS_DIR, 'attachments');

  /**
   * Sanitiza nombre de archivo para prevenir path traversal
   */
  static sanitizeFilename(filename: string): string {
    // Remove path separators and dangerous characters
    return filename
      .replace(/[/\\]/g, '_')
      .replace(/\.\./g, '_')
      .replace(/[<>:"|?*]/g, '_')
      .substring(0, 255); // Limit length
  }

  /**
   * Crea estructura de directorios para adjuntos
   * uploads/attachments/{accountId}/{YYYY-MM}/{emailUid}/
   */
  static async createAttachmentPath(accountId: string, emailUid: number): Promise<string> {
    const now = new Date();
    const yearMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    
    const attachmentPath = path.join(
      this.ATTACHMENTS_DIR,
      accountId,
      yearMonth,
      emailUid.toString()
    );

    await fs.mkdir(attachmentPath, { recursive: true });
    return attachmentPath;
  }

  /**
   * Guarda un archivo adjunto y retorna la ruta relativa
   */
  static async saveAttachment(
    accountId: string,
    emailUid: number,
    filename: string,
    buffer: Buffer
  ): Promise<{ path: string; size: number }> {
    const sanitizedFilename = this.sanitizeFilename(filename);
    const attachmentDir = await this.createAttachmentPath(accountId, emailUid);
    const fullPath = path.join(attachmentDir, sanitizedFilename);
    
    await fs.writeFile(fullPath, buffer);
    
    // Retornar ruta relativa desde uploads/attachments/
    const relativePath = path.join(
      'attachments',
      accountId,
      new Date().getFullYear() + '-' + String(new Date().getMonth() + 1).padStart(2, '0'),
      emailUid.toString(),
      sanitizedFilename
    );

    return {
      path: relativePath.replace(/\\/g, '/'), // Normalizar a forward slashes
      size: buffer.length
    };
  }

  /**
   * Elimina un archivo adjunto
   */
  static async deleteAttachment(relativePath: string): Promise<void> {
    const fullPath = path.join(this.UPLOADS_DIR, relativePath);
    try {
      await fs.unlink(fullPath);
    } catch (error) {
      console.error(`Error deleting attachment ${relativePath}:`, error);
    }
  }

  /**
   * Inicializa directorios de uploads
   */
  static async initializeUploads(): Promise<void> {
    try {
      await fs.mkdir(this.UPLOADS_DIR, { recursive: true });
      await fs.mkdir(this.ATTACHMENTS_DIR, { recursive: true });
    } catch (error) {
      console.error('Error initializing uploads directories:', error);
    }
  }
}
