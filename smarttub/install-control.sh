#!/bin/sh
set -eu

repo_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
python_path="$HOME/smarttub-test/bin/python"
service_user=$(id -un)
nginx_site=/etc/nginx/sites-available/default
nginx_snippet=/etc/nginx/snippets/highjacken-control.conf
control_key=/etc/highjacken-control.env
if [ "$(id -u)" -eq 0 ] || [ ! -x "$python_path" ]; then
    echo 'Kjør som samme bruker som installerte SmartTub-status.' >&2
    exit 1
fi
sudo test -f /etc/highjacken-smarttub.env
sudo test -d /var/www/html/spa-data
sudo test -e /etc/nginx/sites-enabled/default
sudo nginx -t

sudo install -m 0644 "$repo_dir/smarttub/poll.py" "$repo_dir/smarttub/control.py" /usr/local/lib/highjacken/
if ! sudo test -s "$control_key"; then
    sudo install -m 0600 /dev/null "$control_key"
    "$python_path" -c 'import secrets; print("HIGHJACKEN_CONTROL_KEY=" + secrets.token_hex(16))' |
        sudo tee "$control_key" >/dev/null
fi

sudo tee /etc/systemd/system/highjacken-control.service >/dev/null <<EOF
[Unit]
Description=Temperaturstyring for Highjacken
After=network-online.target
Wants=network-online.target

[Service]
User=$service_user
EnvironmentFile=/etc/highjacken-smarttub.env
EnvironmentFile=$control_key
ExecStart="$python_path" /usr/local/lib/highjacken/control.py
Restart=on-failure
RestartSec=5s

[Install]
WantedBy=multi-user.target
EOF

sudo tee "$nginx_snippet" >/dev/null <<'EOF'
location = /api/spa/temperature {
    client_max_body_size 1k;
    proxy_pass http://127.0.0.1:8765;
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_read_timeout 55s;
}
EOF

if ! sudo grep -Fq "include $nginx_snippet;" "$nginx_site"; then
    sudo python3 - "$nginx_site" "$nginx_snippet" <<'PY'
from pathlib import Path
import re
import subprocess
import sys

site = Path(sys.argv[1])
config = site.read_text()
matches = list(re.finditer(r"(?m)^([ \t]*)location /[ \t]*\{", config))
if len(matches) != 1:
    sys.exit("Fant ikke standard location / i Nginx-oppsettet.")
match = matches[0]
updated = config[:match.start()] + match[1] + "include " + sys.argv[2] + ";\n" + config[match.start():]
site.write_text(updated)
if subprocess.run(["nginx", "-t"]).returncode:
    site.write_text(config)
    sys.exit("Nginx-oppsettet ble tilbakeført etter feil.")
PY
fi

sudo nginx -t
sudo systemctl daemon-reload
sudo systemctl enable --now highjacken-control.service
sudo systemctl restart highjacken-control.service
sudo systemctl reload nginx
printf 'Kontrollkode til nettsiden (behold den privat): '
sudo cut -d= -f2 "$control_key"
