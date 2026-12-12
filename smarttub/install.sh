#!/bin/sh
set -eu

repo_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
python_path="$HOME/smarttub-test/bin/python"
service_user=$(id -un)
if [ "$(id -u)" -eq 0 ] || [ ! -x "$python_path" ]; then
    echo 'Kjør som vanlig bruker på Pi-en med ~/smarttub-test opprettet.' >&2
    exit 1
fi
"$python_path" -c 'import aiohttp, smarttub'

sudo install -d -m 0755 /usr/local/lib/highjacken
sudo install -m 0644 "$repo_dir/smarttub/poll.py" /usr/local/lib/highjacken/poll.py
sudo install -d -m 0755 -o "$service_user" /var/www/html/spa-data

credentials=/etc/highjacken-smarttub.env
if ! sudo test -e "$credentials"; then
    sudo install -m 0600 /dev/null "$credentials"
    printf '%s\n' 'SMARTTUB_EMAIL=' 'SMARTTUB_PASSWORD=' | sudo tee "$credentials" >/dev/null
fi
if ! sudo grep -q '^SMARTTUB_EMAIL=.' "$credentials" || ! sudo grep -q '^SMARTTUB_PASSWORD=.' "$credentials"; then
    echo 'Fyll ut SmartTub e-post og passord i fila som åpnes.'
    SUDO_EDITOR=nano sudoedit "$credentials"
fi

sudo tee /etc/systemd/system/highjacken-smarttub.service >/dev/null <<EOF
[Unit]
Description=Hent SmartTub-status for Highjacken
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
User=$service_user
EnvironmentFile=$credentials
ExecStart="$python_path" /usr/local/lib/highjacken/poll.py /var/www/html/spa-data/status.json
TimeoutStartSec=65s
EOF

sudo tee /etc/systemd/system/highjacken-smarttub.timer >/dev/null <<'EOF'
[Unit]
Description=Oppdater SmartTub-status regelmessig

[Timer]
OnActiveSec=2min
OnUnitInactiveSec=2min

[Install]
WantedBy=timers.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now highjacken-smarttub.timer
sudo systemctl start highjacken-smarttub.service
echo 'SmartTub-status er lagret. Last inn vedlikeholdssiden på nytt.'
