const express = require('express');
const router = express.Router();
const multer = require('multer');
const aiController = require('../controllers/aiController');
const authMiddleware = require('../middlewares/authMiddleware');
const { aiLimiter } = require('../middlewares/rateLimiter');

const ALLOWED_UPLOAD_MIMES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
  'text/csv',
  'text/plain',
  'text/markdown',
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
]);

const ALLOWED_UPLOAD_EXT_REGEX = /\.(pdf|docx|xlsx|xls|csv|txt|md|jpe?g|png|webp|gif)$/i;

// Configure multer for memory storage (10MB cap, 1 file, strict extension + MIME validation)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024,
    files: 1,
  },
  fileFilter: (req, file, cb) => {
    const mime = String(file.mimetype || '').toLowerCase();
    const name = String(file.originalname || '').toLowerCase();
    if (ALLOWED_UPLOAD_MIMES.has(mime) || (mime === 'application/octet-stream' && ALLOWED_UPLOAD_EXT_REGEX.test(name))) {
      return cb(null, true);
    }
    if (ALLOWED_UPLOAD_EXT_REGEX.test(name) && mime.startsWith('text/')) {
      return cb(null, true);
    }
    const err = new Error('Định dạng tệp không được hỗ trợ (chỉ hỗ trợ PDF, DOCX, XLSX/CSV, TXT/MD, PNG/JPG/WEBP/GIF).');
    err.statusCode = 400;
    return cb(err, false);
  },
});

const handleOptionalFileUpload = (req, res, next) => {
  const contentType = String(req.headers['content-type'] || '').toLowerCase();
  if (!contentType.includes('multipart/form-data')) {
    return next();
  }
  upload.single('file')(req, res, (err) => {
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ message: 'Tệp vượt quá dung lượng tối đa 10MB.' });
      }
      return res.status(400).json({ message: `Lỗi tải tệp: ${err.message}` });
    }
    if (err) {
      return res.status(err.statusCode || 400).json({ message: err.message || 'Không thể xử lý tệp tải lên.' });
    }
    next();
  });
};

// Protect all AI routes and enforce per-user rate limit
router.use(authMiddleware);
router.use(aiLimiter);

router.get('/pool-status', aiController.getPoolStatus);
router.post('/breakdown', aiController.breakdownTask);
router.get('/prioritize', aiController.prioritizeTasks);

// Multi-session Copilot chat & history management
router.get('/sessions', aiController.getSessions);
router.post('/sessions', aiController.createSession);
router.delete('/sessions/:sessionId', aiController.deleteSession);

router.get('/chat', aiController.getChatHistory);
router.get('/chat/history', aiController.getChatHistory);
router.post('/chat', handleOptionalFileUpload, aiController.chat);
router.post('/chat/stream', handleOptionalFileUpload, aiController.chatStream);
router.delete('/chat', aiController.clearAllChatHistory);

router.post('/summarize', aiController.summarizeTask);
router.post('/generate-plan', aiController.generatePlan);
router.post('/generate-plan-from-file', handleOptionalFileUpload, aiController.generatePlanFromFile);
router.post('/parse-task', aiController.parseTaskFromText);

module.exports = router;
