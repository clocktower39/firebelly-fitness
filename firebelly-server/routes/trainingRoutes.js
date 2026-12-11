const express = require('express');
const trainingController = require('../controllers/trainingController');
const { verifyAccessToken } = require("../middleware/auth");
const { ensureWriteAccess } = require("../middleware/ensureWriteAccess");
const { validate, Joi } = require("express-validation");
const router = express.Router();

const objectId = Joi.string().hex().length(24);
const trainingFields = {
  title: Joi.string().allow("").optional(),
  date: Joi.date().optional(),
  workoutType: Joi.string().allow("").optional(),
  cardio: Joi.object().unknown(true).optional(),
  sports: Joi.object().unknown(true).optional(),
  yoga: Joi.object().unknown(true).optional(),
  pilates: Joi.object().unknown(true).optional(),
  category: Joi.array().items(Joi.string().allow("")).optional(),
  training: Joi.array().items(Joi.array().items(Joi.object().unknown(true))).optional(),
  // Explicit consent to save a lifting workout with NO exercises left (see update_training).
  // Never persisted — it is not in TRAINING_UPDATE_FIELDS.
  allowEmptyTraining: Joi.boolean().optional(),
  workoutFeedback: Joi.object().unknown(true).optional(),
  queuePosition: Joi.number().optional(),
  isTemplate: Joi.boolean().optional(),
  isProgramDay: Joi.boolean().optional(),
  programId: objectId.allow(null).optional(),
  complete: Joi.boolean().optional(),
};
const createTrainingValidate = {
  body: Joi.object({
    userId: objectId.optional(),
    ...trainingFields,
  }),
};
const updateTrainingValidate = {
  body: Joi.object({
    _id: objectId.required(),
    training: Joi.object(trainingFields).unknown(true).required(),
  }),
};
const idBodyValidate = {
  body: Joi.object({
    _id: objectId.required(),
  }).unknown(true),
};
const swapExerciseValidate = {
  body: Joi.object({
    anchorWorkoutId: objectId.required(),
    fromExercise: objectId.required(),
    toExercise: objectId.required(),
    scope: Joi.string().valid("single", "forward").optional(),
    programId: objectId.optional(),
    clientId: objectId.optional(),
    // The exact slot the trainer clicked, so the swap targets only that entry (and its aligned
    // downstream slots) instead of every occurrence of the same exercise id.
    circuitIndex: Joi.number().integer().min(0).optional(),
    entryIndex: Joi.number().integer().min(0).optional(),
    // The open anchor is edited locally by the client; server should touch only cascade targets.
    excludeAnchor: Joi.boolean().optional(),
  }),
};
const addExercisesValidate = {
  body: Joi.object({
    anchorWorkoutId: objectId.required(),
    programId: objectId.optional(),
    // The circuit the exercises were added to in the anchor; later weeks get them in the same one.
    circuitIndex: Joi.number().integer().min(0).optional(),
    // The entries exactly as the editor built them; the controller allowlists their fields and
    // zeroes achieved/feedback on every copy.
    entries: Joi.array().items(Joi.object().unknown(true)).min(1).max(20).required(),
    excludeAnchor: Joi.boolean().optional(),
  }),
};

router.post('/training', verifyAccessToken, trainingController.get_training_by_id);
router.post('/trainingByIds', verifyAccessToken, trainingController.get_training_by_ids);
router.post('/nextWorkout', verifyAccessToken, trainingController.get_next_workout);
router.post('/workouts', verifyAccessToken, trainingController.get_workouts_by_date);
router.post('/updateTraining', validate(updateTrainingValidate, {}, {}), verifyAccessToken, ensureWriteAccess, trainingController.update_training);
router.post('/swapExerciseForward', validate(swapExerciseValidate, {}, {}), verifyAccessToken, ensureWriteAccess, trainingController.swap_exercise_forward);
router.post('/reorderExercisesForward', verifyAccessToken, ensureWriteAccess, trainingController.reorder_exercises_forward);
router.post('/addExercisesForward', validate(addExercisesValidate, {}, {}), verifyAccessToken, ensureWriteAccess, trainingController.add_exercises_forward);
router.post('/createTraining', validate(createTrainingValidate, {}, {}), verifyAccessToken, ensureWriteAccess, trainingController.create_training);
router.post('/trainingWeek', verifyAccessToken, trainingController.get_weekly_training);
router.post('/exerciseHistory', verifyAccessToken, trainingController.get_exercise_history);
router.post('/exerciseProgressSummary', verifyAccessToken, trainingController.get_exercise_progress_summary);
router.post('/exerciseRecords', verifyAccessToken, trainingController.get_exercise_records);
router.post('/sportsDefault', verifyAccessToken, trainingController.get_sports_default);
router.post('/myExerciseList', verifyAccessToken, trainingController.get_exercise_list);
router.post('/copyWorkoutById', verifyAccessToken, ensureWriteAccess, trainingController.copy_workout_by_id);
router.post('/updateWorkoutDateById', validate(idBodyValidate, {}, {}), verifyAccessToken, ensureWriteAccess, trainingController.update_workout_date_by_id);
router.post('/workoutsRange', verifyAccessToken, trainingController.get_workouts_by_range);
router.post('/trainingRangeEnd', verifyAccessToken, trainingController.get_training_range_end);
router.post('/bulkMoveCopyWorkouts', verifyAccessToken, ensureWriteAccess, trainingController.bulk_move_copy_workouts);
router.post('/bulkRescheduleWorkouts', verifyAccessToken, ensureWriteAccess, trainingController.bulk_reschedule_workouts);
router.post('/undoBulkMoveCopy', verifyAccessToken, ensureWriteAccess, trainingController.undo_bulk_move_copy);
router.post('/bulkDeleteWorkouts', verifyAccessToken, ensureWriteAccess, trainingController.bulk_delete_workouts);
router.post('/undoBulkDelete', verifyAccessToken, ensureWriteAccess, trainingController.undo_bulk_delete);
router.post('/deleteWorkoutById', validate(idBodyValidate, {}, {}), verifyAccessToken, ensureWriteAccess, trainingController.delete_workout_by_id);
router.post('/getWorkoutHistory', verifyAccessToken, trainingController.workout_history_request);
router.post('/workoutMonth', verifyAccessToken, trainingController.workout_month_request);
router.post('/workoutYear', verifyAccessToken, trainingController.workout_year_request);
router.post('/workoutTemplates', verifyAccessToken, trainingController.workout_templates_request);
router.get('/getWorkoutQueue', verifyAccessToken, trainingController.get_workout_queue);

module.exports = router;
