export const LEVELS = [
  { id: 'beginner', name: 'Beginner', rating: 450, description: 'Chases pieces and often misses your reply.' },
  { id: 'casual', name: 'Casual', rating: 850, description: 'Looks for good trades and leaves room for surprises.' },
  { id: 'club', name: 'Club', rating: 1250, description: 'Spots short combinations and defends loose pieces.' },
  { id: 'expert', name: 'Expert', rating: 1700, description: 'Calculates longer tactics and punishes small slips.' },
]

export function getLevel(id) {
  return LEVELS.find(level => level.id === id) ?? LEVELS[1]
}
