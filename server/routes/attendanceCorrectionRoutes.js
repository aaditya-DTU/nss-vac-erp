const router = require('express').Router();
const { protect } = require('../middleware/auth');
const { authorize } = require('../middleware/rbac');
const ctrl = require('../controllers/attendanceCorrectionController');

router.use(protect);
router.get('/events', authorize('student'), ctrl.eligibleEvents);
router.get('/mine', authorize('student'), ctrl.listMine);
router.post('/', authorize('student'), ctrl.createRequest);
router.get('/', authorize('admin'), ctrl.listRequests);
router.get('/:id', authorize('admin'), ctrl.getRequest);
router.patch('/:id', authorize('admin'), ctrl.reviewRequest);

module.exports = router;
