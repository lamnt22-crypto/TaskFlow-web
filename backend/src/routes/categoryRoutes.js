const express = require('express');
const router = express.Router();
const categoryController = require('../controllers/categoryController');
const authMiddleware = require('../middlewares/authMiddleware');
const { idParamValidation, categoryValidation } = require('../middlewares/validators');

// Protect all category routes with authentication middleware
router.use(authMiddleware);

// Routes
router.get('/', categoryController.getCategories);
router.post('/', categoryValidation, categoryController.createCategory);
router.put('/:id', [...idParamValidation, ...categoryValidation], categoryController.updateCategory);
router.delete('/:id', idParamValidation, categoryController.deleteCategory);

module.exports = router;
