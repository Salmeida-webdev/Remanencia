# Continuidade offline

O aplicativo mantém no IndexedDB o roteiro já carregado e as alterações pendentes da conta autenticada. Checklist, observações e novas visitas entram em uma fila identificada por visita, para que edições seguidas atualizem o mesmo registro.

Quando a conexão retorna, a fila usa a sessão autenticada para enviar cada registro ao Worker. O Worker valida o perfil e o vínculo com o técnico antes de gravar no D1. A sincronização de evidências guarda os arquivos no R2 privado e mantém no D1 somente os metadados.

Sem conexão, o app sinaliza itens pendentes e não informa que foram gravados na nuvem. Antes de sair, as alterações pendentes precisam ser sincronizadas. Uma sessão dura até sete dias; se expirar enquanto houver trabalho offline, entre novamente com a mesma conta para reenviar a fila.

Os dados locais pertencem ao navegador e ao perfil que os carregou. Ao sair, o app limpa o cache local depois de confirmar que não há alterações pendentes. Em dispositivos compartilhados, saia da conta ao terminar.
