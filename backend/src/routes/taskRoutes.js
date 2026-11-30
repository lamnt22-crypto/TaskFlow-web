const express = require('express');
const router = express.Router();
const taskController = require('../controllers/taskController');
const authMiddleware = require('../middlewares/authMiddleware');
const {
  idParamValidation,
  taskCreateValidation,
  taskUpdateValidation,
} = require('../middlewares/validators');

router.use(authMiddleware);

// Routes
router.get('/', taskController.getTasks);
router.get('/stats', taskController.getTaskStats); // MUST BE BEFORE /:id
router.get('/:id', idParamValidation, taskController.getTaskById);
router.post('/', taskCreateValidation, taskController.createTask);
router.put('/subtasks/:id', idParamValidation, taskController.updateSubtask);
router.put('/:id', taskUpdateValidation, taskController.updateTask);
router.post('/:id/pomodoro', idParamValidation, taskController.incrementPomodoro);
router.delete('/:id', idParamValidation, taskController.deleteTask);

module.exports = router;
