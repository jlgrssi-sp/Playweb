FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    HOST=0.0.0.0 \
    PORT=8080

WORKDIR /app

COPY server.py ./
COPY data ./data
COPY public ./public

RUN useradd -m playweb && chown -R playweb:playweb /app
USER playweb

EXPOSE 8080

CMD ["python3", "server.py"]
