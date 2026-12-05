#!/usr/bin/env bash
# Instala WodBot como servicio en Linux (Oracle Cloud, Raspberry Pi...).
# Uso: desde la carpeta del repositorio:  bash deploy/instalar_linux.sh
set -euo pipefail
cd "$(dirname "$0")/.."
RUTA="$(pwd)"
USUARIO="$(whoami)"

sudo apt-get update -y
sudo apt-get install -y python3 python3-venv chrony
sudo timedatectl set-timezone Europe/Madrid || true
sudo systemctl enable --now chrony || sudo systemctl enable --now chronyd || true

python3 -m venv .venv
.venv/bin/pip install --upgrade pip -q
.venv/bin/pip install -r requirements.txt -q

[ -f config.yaml ] || { cp config.example.yaml config.yaml; echo ">> Edita config.yaml"; }
[ -f .env ] || { cp .env.example .env; echo ">> Edita .env con tus contraseñas"; }
chmod 600 .env

sed -e "s#USUARIO#$USUARIO#g" -e "s#RUTA#$RUTA#g" deploy/wodbot.service | sudo tee /etc/systemd/system/wodbot.service >/dev/null
sudo systemctl daemon-reload
sudo systemctl enable wodbot
echo
echo "Listo. Cuando hayas editado config.yaml y .env:"
echo "  .venv/bin/python -m wodbot probar      # comprueba login y email"
echo "  sudo systemctl start wodbot            # arranca el bot"
echo "  journalctl -u wodbot -f                # ver qué hace"
