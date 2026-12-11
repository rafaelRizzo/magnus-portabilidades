#!/bin/sh
# Roda como root, só pela unit magnus-apply.service. Atende os pedidos do bot, que não tem privilégio.
# O bot cria arquivos vazios em requests/ chamados <16 hex>.<sip|did>. Este script lê só o NOME (nunca o conteúdo),
# roda regenerate-asterisk.sh com a parte pedida e grava o resultado em results/<mesmo nome>.
# results/ é do root e o bot só lê, então ele não consegue redirecionar uma escrita do root (symlink).
set -u

BASE="${APPLY_BASE:-/var/lib/magnus-apply}"
GEN="${APPLY_GEN:-$(dirname "$0")/regenerate-asterisk.sh}"
REQ="$BASE/requests"
RES="$BASE/results"

# O script e a pasta dele rodam como root: recusa se o dono não é root ou se grupo/outros escrevem.
# Pula a checagem onde o stat não é o do GNU (macOS, nos testes) ou com APPLY_INSECURE=1 (só testes).
trusted() {
    info=$(stat -c '%u %a' "$1" 2>/dev/null) || return 0
    [ "${info%% *}" = "0" ] || return 1
    mode=${info#* }
    case "${mode#"${mode%??}"}" in
        *[2367]*) return 1 ;;
    esac
    return 0
}
refused=""
if [ "${APPLY_INSECURE:-0}" != "1" ]; then
    if ! { trusted "$GEN" && trusted "$(dirname "$GEN")"; }; then
        refused="recusado: o script do gerador ou a pasta dele não é do root ou aceita escrita de grupo/outros"
        echo "$refused" >&2
    fi
fi

sip_ids=""
did_ids=""
# Consome cada entrada na hora: pedido que chegar durante a execução fica para a próxima rodada.
# Nome fora do padrão, link e pasta são apagados sem serem seguidos nem lidos.
for f in "$REQ"/* "$REQ"/.[!.]*; do
    [ -e "$f" ] || [ -L "$f" ] || continue
    name=${f##*/}
    if [ -f "$f" ] && [ ! -L "$f" ] && printf '%s' "$name" | grep -Eq '^[0-9a-f]{16}\.(sip|did)$'; then
        case "$name" in
            *.sip) sip_ids="$sip_ids ${name%.sip}" ;;
            *.did) did_ids="$did_ids ${name%.did}" ;;
        esac
    fi
    rm -rf -- "$f"
done

run() {
    [ -n "$2" ] || return 0
    if [ -n "$refused" ]; then
        # Consome os pedidos e avisa o bot: pedido parado reacionaria a unit em laço
        msg="erro: $refused"
    else
        out=$("$GEN" "$1" 2>&1)
        code=$?
        if [ "$code" -eq 0 ]; then
            msg="ok"
        else
            msg="erro $code: $(printf '%s' "$out" | tr '\n\r' '  ' | cut -c1-200)"
        fi
    fi
    for id in $2; do
        tmp="$RES/.$id.$1.tmp"
        printf '%s\n' "$msg" >"$tmp" && mv -f "$tmp" "$RES/$id.$1"
    done
}

run sip "$sip_ids"
run did "$did_ids"

# Resultados antigos não se acumulam
find "$RES" -type f -mmin +10 -delete 2>/dev/null
exit 0
