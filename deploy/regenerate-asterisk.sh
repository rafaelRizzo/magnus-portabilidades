#!/bin/sh
# Regenera arquivos do Asterisk com as mesmas funções que o Magnus chama ao salvar pela tela.
# Uso: regenerate-asterisk.sh sip   -> sip_magnus_user.conf e pjsip_magnus_user.conf (AsteriskAccess::generateSipPeers)
#      regenerate-asterisk.sh did   -> extensions_magnus_did.conf e recarrega o dialplan (AsteriskAccess::writeDidContext)
# Quem chama é deploy/apply-requests.sh, como root, a pedido do bot (que não tem privilégio). À mão: rode como root.
case "$1" in
    sip) fn=generateSipPeers ;;
    did) fn=writeDidContext ;;
    *) echo "uso: $0 sip|did" >&2; exit 2 ;;
esac
MBILLING="${MBILLING_DIR:-/var/www/html/mbilling}"
exec php -r '
defined("YII_DEBUG") or define("YII_DEBUG", false);
$dir = $argv[1];
require $dir . "/yii/framework/yii.php";
Yii::createConsoleApplication($dir . "/protected/config/cron.php");
AsteriskAccess::instance()->{$argv[2]}();
' "$MBILLING" "$fn"
