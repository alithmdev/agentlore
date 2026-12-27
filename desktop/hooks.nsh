; AgentLore also runs on its own, started by a coding agent. Windows can't replace or remove a program that runs.
!macro NSIS_HOOK_PREINSTALL
  nsExec::Exec 'taskkill /F /IM agentlore.exe'
  Pop $0
!macroend

; Taking AgentLore off the computer takes it out of the agents too. The connections are kept, so an update gets them back.
!macro NSIS_HOOK_PREUNINSTALL
  nsExec::Exec 'taskkill /F /IM agentlore.exe'
  Pop $0
  nsExec::Exec '"$INSTDIR\agentlore.exe" disconnect --all --keep'
  Pop $0
!macroend
