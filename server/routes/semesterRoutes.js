const router = require('express').Router();
const { protect } = require('../middleware/auth');
const { authorize } = require('../middleware/rbac');
const ctrl = require('../controllers/semesterController');

router.use(protect, authorize('admin'));
router.get('/', ctrl.overview);
router.post('/preview', ctrl.preview);
router.post('/apply', ctrl.apply);
router.get('/archives/:id', ctrl.getArchive);

module.exports = router;
