FROM python:3.12-slim

WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

RUN apt-get update && apt-get install -y --no-install-recommends curl && rm -rf /var/lib/apt/lists/*

COPY twiggy_api/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir -r requirements.txt

COPY data/twiggy ./data/twiggy
COPY twiggy_api ./twiggy_api

WORKDIR /app/twiggy_api
EXPOSE 8010
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8010"]
