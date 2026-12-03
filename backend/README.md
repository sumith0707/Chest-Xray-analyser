# Backend setup

Use Python 3.12 for the model dependencies. Python 3.14 is not a supported
TensorFlow environment for this setup.

From the project root in PowerShell:

```powershell
uv venv --python 3.12 .venv
uv pip install --python .venv\Scripts\python.exe -r backend\requirements.txt
.\.venv\Scripts\python.exe backend\server.py
```

Then open <http://127.0.0.1:8000>. The `tensorflow` dependency provides the
standalone `keras` package used to load the models.
