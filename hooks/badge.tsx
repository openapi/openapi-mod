// The (>_) badge beside the prompt. A click posts to the hooks module,
// which opens the Openapi menu.
import type { ClientModule } from 'claude-code'

type BadgeProps = { isActive: boolean; label: string }

const PURPLE = '#6D28D9'
const PURPLE_ON = '#8B5CF6'

const Badge: ClientModule<BadgeProps> = (props, surface) => {
  surface.onPointer(event => {
    if (event.type === 'down' && event.button === 'left') surface.post({ action: 'menu' })
  })
  const { Box, Text } = surface.elements
  return (
    <Box backgroundColor={props.isActive ? PURPLE_ON : PURPLE}>
      <Text color="#FFFFFF" bold>
        {props.label}
      </Text>
    </Box>
  )
}

export default Badge
