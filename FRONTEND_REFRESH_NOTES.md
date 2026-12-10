# Frontend refresh

The frontend has been redesigned while preserving the existing vanilla HTML/CSS/JavaScript stack and `/api/analyze` request/response contract.

## What changed
- Reworked the interface into a dark, radiology-workstation-inspired layout.
- Added responsive workflow overview and improved upload / URL input presentation.
- Preserved the existing element IDs and `frontend/app.js` behavior.
- Left backend code, model configuration, and inference logic unchanged.

## Important model-file note
The repository's `.gitignore` excludes `backend/densenet121_cxr14.keras`, and that file was not present in the uploaded ZIP. The backend expects it at that exact path. Keep your locally trained model file in `backend/` when applying this frontend update. Do not delete or overwrite it.

## Scope note
The current backend response includes quality/chest-check rejection status, class probabilities, positive labels, normal-candidate/review flags, and CAM overlays. It does not currently return a 20-pass uncertainty score, so the refreshed UI intentionally does not display a fabricated uncertainty metric.
