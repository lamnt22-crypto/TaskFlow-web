const express = require('express');
const router = express.Router();
const aiController = require('../controllers/aiController');
const authMiddleware = require('../middlewares/authMiddleware');

const multer = require('multer');

// Configure multer for memory storage (10MB cap for documents & images)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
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
      return res.status(400).json({ message: err.message || 'Không thể xử lý tệp tải lên.' });
    }
    next();
  });
};

// Protect all AI routes
router.use(authMiddleware);

router.get('/pool-status', aiController.getPoolStatus);
router.post('/breakdown', aiController.breakdownTask);
router.get('/prioritize', aiController.prioritizeTasks);

// Multi-session Copilot chat & history management
router.get('/sessions', aiController.getSessions);
router.post('/sessions', aiController.createSession);
router.delete('/sessions/:sessionId', aiController.deleteSession);

router.get('/chat', aiController.getChatHistory);
router.post('/chat', handleOptionalFileUpload, aiController.chat);
router.post('/chat/stream', handleOptionalFileUpload, aiController.chatStream);
router.delete('/chat', aiController.clearAllChatHistory);

router.post('/summarize', aiController.summarizeTask);
router.post('/generate-plan', aiController.generatePlan);
router.post('/generate-plan-from-file', handleOptionalFileUpload, aiController.generatePlanFromFile);
router.post('/parse-task', aiController.parseTaskFromText);

module.exports = router;
