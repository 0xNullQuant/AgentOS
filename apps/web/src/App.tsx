import { Container, Paper, Stack, Typography } from '@mui/material'
import { PACKAGE_VERSION, SERVICE_NAME } from '@agentos/shared'

export function App() {
  return (
    <Container maxWidth="md" sx={{ py: 6 }}>
      <Paper sx={{ p: 4 }}>
        <Stack spacing={1.5}>
          <Typography variant="h4">{SERVICE_NAME} · P2 任务引擎</Typography>
          <Typography color="text.secondary">
            本地服务骨架已就绪（版本 {PACKAGE_VERSION}）。管理接口与工作台将在后续正式阶段实现。
          </Typography>
        </Stack>
      </Paper>
    </Container>
  )
}
